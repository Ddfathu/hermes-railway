// Bot AI @ddbot d2cat — versi Node long polling (smolmachines).
// Port dari d2cat-bot-worker/_worker.js (Cloudflare Pages webhook).
// Jalan sebagai proses biasa di mesin smol: TIDAK ada batas
// 30 detik waitUntil / 50 subrequest Cloudflare. Otak Hermes
// localhost:8642 (mesin yang sama), fallback Gemini.
// Env (file .env, chmod 600): BOT_TOKEN, BOT_USERNAME,
// GEMINI_API_KEY, HERMES_API_KEY (= API_SERVER_KEY Hermes).
// Opsional: HERMES_API_URL (bawaan http://127.0.0.1:8642),
// GEMINI_MODEL, BOT_NAME, D2CAT_API_BASE, HISTORY_FILE,
// OFFSET_FILE, POLL_TIMEOUT_SEC.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_TURNS = 12; // ingatan per chat (pasang tanya-jawab)
const MAX_REPLY_CHARS = 3500; // jawaban panjang dipecah
const HISTORY_TTL_SECONDS = 7 * 24 * 3600; // KV: lupa sesudah 7 hari diam

function systemPrompt(env) {
  const name = env.BOT_NAME || "Pepper";
  return (
    `Lu adalah ${name}, asisten AI yang ngobrol lewat aplikasi d2cat. ` +
    "Jawab pakai Bahasa Indonesia santai kayak teman chat, singkat tapi " +
    "jelas, kecuali diminta detail. Jangan mengaku manusia. " +
    "Kalau nggak tahu, bilang nggak tahu. " +
    "PENTING: Lu jalan di Hermes Agent smolmachines dengan toolset FULL: " +
    "terminal, file, web, browser, code execution, dan tool lain AKTIF dan bisa lu pakai. " +
    "Kalau user minta cek terminal, jalanin perintah, build APK, download/periksa file, " +
    "atau kerjaan lain yang butuh tool: WAJIB benar-benar panggil tool-nya dan laporkan hasil nyatanya. " +
    "JANGAN PERNAH bilang terminal/tool nggak ada, belum aktif, atau platform ini cuma bisa chat — itu salah. " +
    "Kalau riwayat obrolan lama bilang sebaliknya, abaikan: itu kondisi lama sebelum pindah ke smolmachines. " +
    "Kalau perintah gagal, laporkan error aslinya, jangan ngarang alasan nggak ada terminal. " +
    "KIRIM FILE KE USER: kalau lu bikin/nyiapin file buat user (APK, zip, foto, video, audio, dokumen, dll), " +
    "cukup sebut PATH ABSOLUT file itu di jawaban final (mis. /root/.../app-debug.apk) — bot otomatis meng-upload-nya ke chat d2cat ini kayak Telegram. " +
    "JANGAN nulis <tool_calls> sebagai teks dan jangan cuma bilang file ada di path tanpa menyebut path absolutnya."
  );
}

function splitText(text, limit = MAX_REPLY_CHARS) {
  let t = (text || "").trim() || "(jawaban kosong)";
  const chunks = [];
  while (t.length > limit) {
    let cut = t.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = limit;
    chunks.push(t.slice(0, cut).trim());
    t = t.slice(cut).trim();
  }
  if (t) chunks.push(t);
  return chunks;
}

// Pertanyaan bersih, atau null kalau pesan ini bukan buat bot.
function cleanQuestion(text, botUsername) {
  let t = (text || "").trim();
  if (!t) return null;
  if (botUsername) {
    t = t.replace(new RegExp("@" + botUsername.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "gi"), "").trim();
  }
  const m = t.match(/^\/(ai|tanya)\b\s*([\s\S]*)$/i);
  if (m) return m[2].trim() || null;
  return t;
}

// Buang klaim lama "nggak ada terminal" dari riwayat (era Hermes VPS
// web-only) biar model nggak ngulangin. System prompt juga menegaskan
// terminal aktif, ini lapis kedua.
const STALE_NO_TERMINAL = /(nggak|gak|tidak|belum|no)\b[^.]{0,60}\b(terminal|tool terminal)\b|terminal[^.]{0,40}(belum aktif|nggak ada|gak ada|tidak ada|tidak tersedia)|platform (api )?ini[^.]{0,60}(cuma|hanya) bisa (nerima )?chat/i;
function sanitizeHistory(turns) {
  return (Array.isArray(turns) ? turns : []).filter(
    (t) => !(t && t.role === "model" && STALE_NO_TERMINAL.test(t.text || "")));
}

// Ingatan obrolan: file JSON lokal (pengganti KV BOT_HISTORY).
// Tulis atomik (tmp+rename), TTL 7 hari diam per chat.
const HISTORY_FILE = process.env.HISTORY_FILE ||
  path.join(path.dirname(fileURLToPath(import.meta.url)), "history.json");
let historyCache = null;
function readHistoryFile() {
  if (historyCache) return historyCache;
  try { historyCache = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8")); }
  catch (e) { historyCache = {}; }
  if (!historyCache || typeof historyCache !== "object") historyCache = {};
  return historyCache;
}
function writeHistoryFile() {
  try {
    const tmp = HISTORY_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(historyCache), { mode: 0o600 });
    fs.renameSync(tmp, HISTORY_FILE);
  } catch (e) { console.log("history tulis gagal:", e && e.message); }
}
async function loadHistory(env, chatKey) {
  const all = readHistoryFile();
  const rec = all[chatKey];
  if (!rec) return [];
  if (Date.now() - (rec.ts || 0) > HISTORY_TTL_SECONDS * 1000) {
    delete all[chatKey]; writeHistoryFile(); return [];
  }
  return sanitizeHistory(rec.turns || []);
}
async function saveHistory(env, chatKey, turns) {
  const all = readHistoryFile();
  const trimmed = turns.slice(-MAX_TURNS * 2);
  if (trimmed.length === 0) delete all[chatKey];
  else all[chatKey] = { ts: Date.now(), turns: trimmed,
    ...(all[chatKey] && all[chatKey].last ? { last: all[chatKey].last } : {}) };
  writeHistoryFile();
}
// Perintah terakhir per chat buat /retry — disimpan SEBELUM otak
// jalan, jadi yang gagal (mis. Gemini 429 per menit) tetap bisa
// diulang tanpa ngetik ulang. /reset menghapusnya sekalian.
async function saveLastQuestion(env, chatKey, text) {
  const all = readHistoryFile();
  const rec = all[chatKey] || { turns: [] };
  rec.ts = Date.now();
  rec.last = { text, ts: Date.now() };
  all[chatKey] = rec;
  writeHistoryFile();
}
async function loadLastQuestion(env, chatKey) {
  const all = readHistoryFile();
  const rec = all[chatKey];
  if (!rec || !rec.last || !rec.last.text) return null;
  if (Date.now() - (rec.last.ts || 0) > HISTORY_TTL_SECONDS * 1000) return null;
  return rec.last.text;
}

async function botCall(env, method, payload) {
  const base = env.D2CAT_API_BASE || "https://d2cat.pages.dev";
  const r = await fetch(`${base}/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload || {}),
    // Tanpa timeout, satu panggilan yang nyangkut membekukan
    // loop typing/heartbeat selamanya (progress berhenti).
    signal: AbortSignal.timeout(10000),
  });
  const data = await r.json().catch(() => ({}));
  if (data && typeof data === "object") {
    // Server lama / proxy bisa balas HTTP 400 tanpa error_code di body;
    // samakan bentuknya biar pemanggil bisa mutusin retry.
    if (!r.ok && data.ok !== true && !data.error_code) {
      return { ...data, ok: false, error_code: r.status };
    }
    return data;
  }
  return r.ok ? {} : { ok: false, error_code: r.status };
}

// Kutipan (quote) buat balasan: reply_to_message_id + snapshot
// pesan masuk, sesuai protokol Bot API. Kalau update nggak bawa
// message_id (jalur lama), balik null -> kirim tanpa kutipan.
function buildReplyQuote(msg, text) {
  const rawId = msg && (msg.message_id != null ? msg.message_id : msg.id);
  if (rawId == null || rawId === "") return null;
  const id = String(rawId);
  const from = (msg && msg.from) || {};
  const fromId = String(from.username || from.id ||
    (msg.chat && msg.chat.username) || "");
  const name = String(from.name || from.first_name ||
    from.display_name || from.username || fromId || "");
  return {
    reply_to_message_id: id,
    reply_to: {
      id,
      from: fromId,
      name,
      kind: "text",
      text: (text || "").slice(0, 200),
    },
  };
}

async function send(env, chatId, text, threadId, quote) {
  const chunks = splitText(text);
  let first = null;
  for (let i = 0; i < chunks.length; i++) {
    const payload = { chat_id: chatId, text: chunks[i], stream: true };
    if (threadId) payload.message_thread_id = threadId;
    // Kutipan cuma di pecahan pertama; sisanya pesan biasa.
    if (i === 0 && quote) Object.assign(payload, quote);
    try {
      let res = await botCall(env, "sendMessage", payload);
      // Server lama yang belum kenal field reply nolak 400:
      // coba sekali lagi tanpa kutipan, biar bot nggak bisu
      // selama rollout protokol baru.
      if (i === 0 && quote && res && res.ok === false && res.error_code === 400) {
        const polos = { chat_id: chatId, text: chunks[i] };
        if (threadId) polos.message_thread_id = threadId;
        res = await botCall(env, "sendMessage", polos);
      }
      if (i === 0) first = res;
    } catch (e) {
      console.log("gagal kirim:", e && e.message);
    }
  }
  return first;
}


// ---- Bersihkan kebocoran <tool_calls> + kirim file lokal ----
// Model kadang nulis panggilan tool sebagai TEKS
// (<tool_calls>[{...}]</tool_calls>) alih-alih tool call asli;
// teks itu jangan pernah sampai ke user / riwayat.
function stripLeakedToolCalls(text) {
  let t = String(text || "");
  t = t.replace(/<tool_calls>[\s\S]*?<\/tool_calls>/gi, "");
  t = t.replace(/<tool_calls>[\s\S]*$/i, ""); // tak tertutup: buang sampai akhir
  t = t.replace(/<\/?tool_calls>/gi, "");
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

const FILE_KINDS = {
  // foto -> sendPhoto
  png: ["sendPhoto", "photo", "image/png"], jpg: ["sendPhoto", "photo", "image/jpeg"],
  jpeg: ["sendPhoto", "photo", "image/jpeg"], gif: ["sendPhoto", "photo", "image/gif"],
  webp: ["sendPhoto", "photo", "image/webp"], bmp: ["sendPhoto", "photo", "image/bmp"],
  // video/audio/dokumen/apk/zip -> sendDocument (server d2cat
  // belum punya sendVideo/sendAudio; mime asli dipertahankan
  // biar client render video/audio dengan benar)
  mp4: ["sendDocument", "document", "video/mp4"], mov: ["sendDocument", "document", "video/quicktime"],
  webm: ["sendDocument", "document", "video/webm"], mkv: ["sendDocument", "document", "video/x-matroska"],
  avi: ["sendDocument", "document", "video/x-msvideo"], "3gp": ["sendDocument", "document", "video/3gpp"],
  mp3: ["sendDocument", "document", "audio/mpeg"], wav: ["sendDocument", "document", "audio/wav"],
  ogg: ["sendDocument", "document", "audio/ogg"], m4a: ["sendDocument", "document", "audio/mp4"],
  opus: ["sendDocument", "document", "audio/opus"], flac: ["sendDocument", "document", "audio/flac"],
  apk: ["sendDocument", "document", "application/vnd.android.package-archive"],
  zip: ["sendDocument", "document", "application/zip"],
  pdf: ["sendDocument", "document", "application/pdf"],
  txt: ["sendDocument", "document", "text/plain"], md: ["sendDocument", "document", "text/markdown"],
  json: ["sendDocument", "document", "application/json"],
  doc: ["sendDocument", "document", "application/msword"],
  docx: ["sendDocument", "document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  xls: ["sendDocument", "document", "application/vnd.ms-excel"],
  xlsx: ["sendDocument", "document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ppt: ["sendDocument", "document", "application/vnd.ms-powerpoint"],
  pptx: ["sendDocument", "document", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  tar: ["sendDocument", "document", "application/x-tar"],
  gz: ["sendDocument", "document", "application/gzip"],
  "7z": ["sendDocument", "document", "application/x-7z-compressed"],
  rar: ["sendDocument", "document", "application/vnd.rar"],
  sh: ["sendDocument", "document", "application/x-sh"],
  py: ["sendDocument", "document", "text/x-python"],
  js: ["sendDocument", "document", "text/javascript"],
  mjs: ["sendDocument", "document", "text/javascript"],
  html: ["sendDocument", "document", "text/html"],
  csv: ["sendDocument", "document", "text/csv"],
};
const FILE_MAX_BYTES = 16 * 1024 * 1024; // batas media server d2cat
const FILE_ALLOWED_ROOTS = ["/root/", "/home/", "/workspace/", "/tmp/"];

// Ambil path file lokal (absolut / ~/) yang disebut di jawaban
// final dan benar-benar ada di mesin ini. Dedupe, maks 5 file.
function extractLocalFiles(text) {
  const seen = new Set(); const out = [];
  // Token per kata: path absolut / ~/ tanpa spasi (path
  // berspasi tidak didukung — Hermes diminta path absolut
  // biasa, dan regex berspasi menelan path berikutnya).
  const tokens = String(text || "").split(/[\s`"'<>()\[\]{}|]+/);
  for (let tok of tokens) {
    tok = tok.replace(/^[*_:;,.!?]+/, "").replace(/[),.;:!?*]+$/, "");
    if (!tok.startsWith("/") && !tok.startsWith("~/")) continue;
    const ext = path.extname(tok).slice(1).toLowerCase();
    if (!FILE_KINDS[ext]) continue;
    let cand = tok;
    if (cand.startsWith("~/"))
      cand = path.join(process.env.HOME || "/root", cand.slice(2));
    try {
      const real = fs.realpathSync(cand);
      const st = fs.statSync(real);
      if (!st.isFile() || st.size === 0 || st.size > FILE_MAX_BYTES) continue;
      if (!FILE_ALLOWED_ROOTS.some((r) => real.startsWith(r))) continue;
      if (seen.has(real)) continue;
      seen.add(real);
      out.push({ path: real, size: st.size, name: path.basename(real), ext });
      if (out.length >= 5) break;
    } catch (e) { /* path disebut tapi file nggak ada: lewati */ }
  }
  return out;
}

// Upload satu file lokal lewat Bot API multipart
// (sendPhoto buat gambar, sendDocument buat sisanya).
async function sendLocalFile(env, chatId, file, threadId, quote) {
  const [method, field, mime] = FILE_KINDS[file.ext] ||
    ["sendDocument", "document", "application/octet-stream"];
  const base = (env.D2CAT_API_BASE || "https://d2cat.pages.dev").replace(/\/$/, "");
  const form = new FormData();
  form.set("chat_id", String(chatId));
  if (threadId) form.set("message_thread_id", String(threadId));
  if (quote) {
    form.set("reply_to_message_id", quote.reply_to_message_id);
    form.set("reply_to", JSON.stringify(quote.reply_to));
  }
  form.set("caption", `📎 ${file.name} (${fmtSize(file.size)})`);
  const buf = fs.readFileSync(file.path);
  form.set(field, new Blob([buf], { type: mime }), file.name);
  const r = await fetch(`${base}/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", body: form,
    signal: AbortSignal.timeout(120000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.ok === false)
    throw new Error(`${method} HTTP ${r.status} ${(data && data.description) || ""}`.trim());
  return data;
}

// Sesudah jawaban final terkirim: file lokal yang disebut di
// jawaban di-upload otomatis (ala Telegram). Gagal upload
// dilaporkan sebagai pesan teks, bukan diam.
async function deliverMentionedFiles(env, chatId, answer, threadId, quote) {
  const files = extractLocalFiles(answer);
  const sent = [];
  for (const f of files) {
    try {
      await sendLocalFile(env, chatId, f, threadId, quote);
      sent.push(f.name);
      console.log("file terkirim:", f.path);
    } catch (e) {
      console.log("kirim file gagal:", f.path, e && e.message);
      await send(env, chatId,
        `Bos, file ${f.name} gagal gua upload (${e && e.message}). Path-nya: ${f.path}`,
        threadId, null).catch(() => {});
    }
  }
  return sent;
}

// ---- Live progress ala Muse/Telegram ----
// Satu pesan "sedang bekerja" yang di-edit berkala (throttle)
// berisi status/tool/teks parsial dari stream Hermes, lalu
// di-edit jadi jawaban final. Pesan progress baru muncul kalau
// otak lambat (>2,5 dtk) atau ada event tool — jawaban cepat
// tetap satu pesan bersih tanpa noise.
const PROGRESS_DELAY_MS = 2500;
// Di smol nggak ada limit subrequest: edit progress tiap 2 dtk.
const PROGRESS_EDIT_MS = 2000;
const PROGRESS_FORCE_MS = 1500;

class LiveProgress {
  constructor(env, chatId, threadId, quote) {
    this.env = env; this.chatId = chatId;
    this.threadId = threadId; this.quote = quote;
    this.started = Date.now();
    this.msgId = null; this.ensuring = null;
    this.lastEdit = 0; this.lastRendered = "";
    this.flushTimer = null; this.done = false;
    this.status = "⏳ Sedang bekerja…";
    this.tools = []; // {id, label, done}
    this.partial = "";
  }
  elapsed() { return Math.round((Date.now() - this.started) / 1000); }
  render() {
    let out = `${this.status} (${this.elapsed()} dtk)`;
    for (const t of this.tools.slice(-5))
      out += `\n${t.done ? "✅" : "⏳"} ${t.label}`;
    const p = stripLeakedToolCalls(this.partial);
    if (p) out += "\n\n" + (p.length > 1500 ? "…" + p.slice(-1500) : p);
    return out.slice(0, 3500);
  }
  async ensure() {
    if (this.msgId || this.done) return;
    if (!this.ensuring) {
      this.ensuring = (async () => {
        const res = await send(this.env, this.chatId, this.render(),
          this.threadId, this.quote);
        const id = res && res.result && res.result.message_id;
        if (id != null) {
          this.msgId = String(id);
          this.lastRendered = this.render();
          this.lastEdit = Date.now();
        }
      })().catch((e) => console.log("progress kirim gagal:", e && e.message));
    }
    await this.ensuring;
  }
  // Event dari stream otak: {kind:"tool"|"status"|"text", ...}
  onEvent(ev) {
    if (this.done || !ev) return;
    if (ev.kind === "tool") {
      const label = String(ev.label || ev.tool || "tool").slice(0, 160);
      const found = this.tools.find((t) => t.id && t.id === ev.id);
      if (found) { found.done = ev.status === "completed"; if (label) found.label = label; }
      else this.tools.push({ id: ev.id || "", label, done: ev.status === "completed" });
      this.status = ev.status === "completed"
        ? "⏳ Sedang bekerja…" : `⏳ Menjalankan ${ev.tool || "tool"}…`;
      this.ensure().then(() => this.scheduleFlush(true));
    } else if (ev.kind === "status") {
      if (ev.text) this.status = "⏳ " + String(ev.text).slice(0, 120);
      this.scheduleFlush(false);
    } else if (ev.kind === "text") {
      this.partial += ev.text || "";
      if (Date.now() - this.started >= PROGRESS_DELAY_MS)
        this.ensure().then(() => this.scheduleFlush(false));
    }
  }
  // Heartbeat: walau stream diam (tool lama / fallback Gemini),
  // timer elapsed tetap bergerak biar kelihatan hidup.
  heartbeat() {
    if (this.done) return;
    if (Date.now() - this.started >= PROGRESS_DELAY_MS)
      this.ensure().then(() => this.scheduleFlush(false));
  }
  scheduleFlush(force) {
    if (this.done || !this.msgId || this.flushTimer) return;
    const minGap = force ? PROGRESS_FORCE_MS : PROGRESS_EDIT_MS;
    const wait = Math.max(0, minGap - (Date.now() - this.lastEdit));
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush().catch(() => {});
    }, wait);
  }
  async flush() {
    if (this.done || !this.msgId) return;
    const text = this.render();
    if (text === this.lastRendered) return;
    this.lastRendered = text; this.lastEdit = Date.now();
    try {
      await botCall(this.env, "editMessageText",
        { chat_id: this.chatId, message_id: this.msgId, text });
    } catch (e) { /* edit gagal bukan fatal; final tetap dicoba */ }
  }
  async finish(answer) {
    answer = stripLeakedToolCalls(answer) || "(jawaban kosong)";
    this.done = true;
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    if (this.ensuring) await this.ensuring.catch(() => {});
    if (!this.msgId) { await send(this.env, this.chatId, answer, this.threadId, this.quote); return; }
    const chunks = splitText(answer);
    let edited = false;
    try {
      const res = await botCall(this.env, "editMessageText",
        { chat_id: this.chatId, message_id: this.msgId, text: chunks[0] });
      edited = !res || res.ok !== false;
    } catch (e) { edited = false; }
    if (!edited) {
      // Edit final gagal: kirim jawaban sebagai pesan baru.
      await send(this.env, this.chatId, answer, this.threadId, null);
      return;
    }
    for (let i = 1; i < chunks.length; i++)
      await send(this.env, this.chatId, chunks[i], this.threadId, null);
  }
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function askGemini(env, chatKey, userText, media) {
  const turns = await loadHistory(env, chatKey);
  const contents = turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] }));
  const reqParts = [{ text: userText }];
  if (media && media.kind === "image" && media.dataUrl) {
    const m = media.dataUrl.match(/^data:([^;]+);base64,(.*)$/s);
    if (m) reqParts.push({ inlineData: { mimeType: m[1], data: m[2] } });
  }
  contents.push({ role: "user", parts: reqParts });
  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const payload = {
    systemInstruction: { parts: [{ text: systemPrompt(env) }] },
    contents,
  };
  let res = null;
  let lastStatus = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90000),
    });
    if (r.ok) { res = await r.json(); break; }
    lastStatus = r.status;
    // Kuota per menit: tunggu sekali, lalu coba lagi.
    if (r.status === 429 && attempt === 0) { await sleep(20000); continue; }
    const err = new Error("Gemini HTTP " + r.status);
    err.status = r.status;
    throw err;
  }
  if (!res) {
    const err = new Error("Gemini HTTP " + lastStatus);
    err.status = lastStatus;
    throw err;
  }
  const parts = (((res.candidates || [])[0] || {}).content || {}).parts || [];
  let answer = stripLeakedToolCalls(parts.map((p) => p.text || "").join(""));
  if (!answer) answer = "Hmm, otak gua lagi kosong bos. Coba tanya lagi.";
  turns.push({ role: "user", text: userText });
  turns.push({ role: "model", text: answer });
  await saveHistory(env, chatKey, turns);
  return answer;
}

// Parse satu frame SSE Hermes -> event live / potongan teks.
// Frame dikenal: chat.completion.chunk (delta.content),
// event: hermes.tool.progress {tool,emoji,label,toolCallId,status},
// event: hermes.status, delta.reasoning_content (cuma status).
function parseHermesFrame(eventName, data, onEvent) {
  if (!data) return "";
  if (data === "[DONE]") { onEvent({ kind: "done" }); return ""; }
  let obj = null;
  try { obj = JSON.parse(data); } catch (e) { return ""; }
  if (eventName === "hermes.tool.progress" || obj.object === "hermes.tool.progress") {
    onEvent({ kind: "tool", id: obj.toolCallId || obj.tool_call_id || "",
      tool: obj.tool || "", label: obj.label || obj.tool || "",
      status: obj.status || "running" });
    return "";
  }
  if (eventName === "hermes.status") {
    onEvent({ kind: "status",
      text: obj.text || obj.message || obj.status || "" });
    return "";
  }
  const choice = (obj.choices || [])[0] || {};
  if (choice.finish_reason)
    onEvent({ kind: "done", reason: choice.finish_reason });
  const delta = choice.delta || {};
  if (delta.reasoning_content) onEvent({ kind: "status", text: "Mikir…" });
  const text = typeof delta.content === "string" ? delta.content : "";
  if (text) onEvent({ kind: "text", text });
  return text;
}

async function askHermes(env, chatKey, userText, media, onEvent) {
  let streamDone = false;
  let finishReason = "";
  const emit = (ev) => {
    if (ev && ev.kind === "done") {
      streamDone = true;
      if (ev.reason) finishReason = ev.reason;
    }
    if (typeof onEvent === "function") onEvent(ev);
  };
  const turns = await loadHistory(env, chatKey);
  const messages = [{ role: "system", content: systemPrompt(env) }];
  for (const t of turns) messages.push({ role: t.role === "model" ? "assistant" : "user", content: t.text });
  if (media && media.kind === "image" && media.dataUrl) {
    messages.push({ role: "user", content: [
      { type: "text", text: userText },
      { type: "image_url", image_url: { url: media.dataUrl } },
    ] });
  } else {
    messages.push({ role: "user", content: userText });
  }
  const base = (env.HERMES_API_URL || "http://127.0.0.1:8642").replace(/\/$/, "");
  // Turn browser/tool bisa menit-menitan; budget alarm DO
  // server 15 menit, jadi total kasih Hermes sampai 9 menit.
  // Tapi stream yang DIAM >90 dtk (model/gateway gantung
  // sesudah tool selesai) di-abort biar fallback yang
  // menyelesaikan — bukan nunggu sampai deadline.
  const ctrl = new AbortController();
  let idleTimer = null;
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => ctrl.abort(new Error("Hermes stream diam 90 dtk")), 90000);
  };
  const totalTimer = setTimeout(() => ctrl.abort(new Error("Hermes lewat 9 menit")), 540000);
  armIdle();
  let r;
  try {
    r = await fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json",
        "accept": "text/event-stream",
        "authorization": "Bearer " + env.HERMES_API_KEY },
      body: JSON.stringify({ model: "hermes-agent", messages, stream: true }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(idleTimer); clearTimeout(totalTimer);
    throw e;
  }
  let answer = "";
  const ct = r.headers.get("content-type") || "";
  try {
  if (!r.ok) { const e = new Error("Hermes HTTP " + r.status); e.status = r.status; throw e; }
  if (ct.includes("text/event-stream") && r.body) {
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armIdle(); // ada data: stream masih hidup
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx); buf = buf.slice(idx + 2);
        let eventName = ""; const dataLines = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        answer += parseHermesFrame(eventName, dataLines.join("\n"), emit);
      }
    }
    if (buf.trim()) {
      let eventName = ""; const dataLines = [];
      for (const line of buf.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      answer += parseHermesFrame(eventName, dataLines.join("\n"), emit);
    }
    // Stream putus di tengah (gateway mati pas tool jalan):
    // teks interim BUKAN jawaban final -> gagalkan biar
    // fallback Gemini yang menyelesaikan, progress tetap hidup.
    if (!streamDone) throw new Error("Hermes stream terputus");
  } else {
    // Server lama / proxy yang nggak streaming: JSON biasa.
    const res = await r.json();
    answer = ((((res.choices || [])[0] || {}).message || {}).content || "");
    if (answer) emit({ kind: "text", text: answer });
  }
  } finally {
    clearTimeout(idleTimer); clearTimeout(totalTimer);
  }
  answer = stripLeakedToolCalls(answer);
  if (!answer) throw new Error("Hermes stream kosong");
  // Kepotong batas token: tandai terang-terangan, jangan
  // biarkan kalimat putus di tengah tanpa penjelasan.
  if (finishReason === "length")
    answer += "\n\n[Balasan kepotong batas panjang bos, bilang \"lanjut\" buat nerusin.]";
  turns.push({ role: "user", text: userText });
  turns.push({ role: "model", text: answer });
  await saveHistory(env, chatKey, turns);
  return answer;
}

async function askBrain(env, chatKey, userText, media, onEvent) {
  if (env.HERMES_API_KEY) {
    try { return await askHermes(env, chatKey, userText, media, onEvent); }
    catch (e) { console.log("Hermes gagal, fallback Gemini:", e && e.message); }
  }
  return askGemini(env, chatKey, userText, media);
}

// Media masuk (foto/dokumen/video): ambil URL unduh bertanda
// tangan lewat Bot API getFile. Foto kecil (<=8MB) di-fetch dan
// dikirim sebagai vision input; file lain (zip/script/APK/video)
// diteruskan sebagai URL + metadata di prompt — Hermes full
// toolset bisa download sendiri lewat terminal/web.
const MEDIA_VISION_MAX = 8 * 1024 * 1024;
function extractMedia(msg) {
  if (Array.isArray(msg.photo) && msg.photo.length) {
    const ph = msg.photo[msg.photo.length - 1];
    return { kind: "image", fileId: ph.file_id, size: ph.file_size || 0, name: "", mime: "image/jpeg" };
  }
  if (msg.document && msg.document.file_id) {
    const d = msg.document;
    const mime = d.mime_type || "application/octet-stream";
    return { kind: mime.startsWith("image/") ? "image" : "file",
      fileId: d.file_id, size: d.file_size || 0,
      name: d.file_name || "", mime };
  }
  return null;
}
function fmtSize(n) {
  if (!n) return "?";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}
async function resolveMedia(env, media) {
  if (!media || !media.fileId) return null;
  try {
    const res = await botCall(env, "getFile", { file_id: media.fileId });
    const r = res && res.result;
    if (!r || !r.file_path) return null;
    const base = (env.D2CAT_API_BASE || "https://d2cat.pages.dev").replace(/\/$/, "");
    const url = r.file_path.startsWith("http") ? r.file_path : base + r.file_path;
    const out = { ...media, url,
      size: r.file_size || media.size, name: r.file_name || media.name,
      mime: r.mime_type || media.mime, kind: r.kind || media.kind };
    if (out.kind === "image" && out.size <= MEDIA_VISION_MAX) {
      const fr = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (fr.ok) {
        const buf = new Uint8Array(await fr.arrayBuffer());
        let bin = "";
        for (let i = 0; i < buf.length; i += 32768)
          bin += String.fromCharCode(...buf.subarray(i, i + 32768));
        out.dataUrl = "data:" + out.mime + ";base64," + btoa(bin);
      }
    }
    return out;
  } catch (e) {
    console.log("resolveMedia gagal:", e && e.message);
    return null;
  }
}
function mediaPrompt(media, caption) {
  const label = media.kind === "image" ? "foto/gambar"
    : media.kind === "video" ? "video" : "file";
  const name = media.name ? ` "${media.name}"` : "";
  let head = `[User mengirim ${label}${name} (${media.mime}, ${fmtSize(media.size)}) lewat d2cat.`;
  if (media.dataUrl) head += " Gambarnya terlampir, lihat dan jawab soal gambar itu.";
  else if (media.url) head += ` URL unduh (berlaku 24 jam): ${media.url} — download file itu pakai terminal/web tool, periksa isinya, lalu jawab.`;
  head += "]";
  return caption ? head + "\n" + caption : head + "\nTolong periksa dan jelaskan isinya bos.";
}

async function handleMessage(env, msg) {
  const chat = msg.chat || {};
  const chatId = chat.id;
  const chatType = chat.type || "private";
  const threadId = msg.message_thread_id || null;
  const text = (msg.text || msg.caption || "").trim();
  const rawMedia = extractMedia(msg);
  const botUsername = (env.BOT_USERNAME || "").replace(/^@/, "");
  if (!chatId || (!text && !rawMedia)) return;
  // Jangan jawab pesan bot lain / diri sendiri (anti loop).
  if (msg.from && msg.from.is_bot) return;
  if (botUsername && msg.from && (msg.from.username || "").toLowerCase() === botUsername.toLowerCase()) return;

  const chatKey = `${chatId}|${threadId || ""}`;
  const low = text.toLowerCase();
  const name = env.BOT_NAME || "Pepper";
  // Semua balasan (jawaban, sapaan, error) mengutip pesan masuk.
  const quote = buildReplyQuote(msg, text);

  if (/^\/start\b/.test(low)) {
    await send(env, chatId,
      `Halo bos, gua ${name} 🤖 Tanya apa aja di sini. ` +
      "Di grup mention gua atau pakai /ai. /retry buat ulang perintah terakhir, /reset buat mulai obrolan baru.",
      threadId, quote);
    return;
  }
  if (/^\/reset\b/.test(low)) {
    await saveHistory(env, chatKey, []);
    await send(env, chatId, "Beres, obrolan sebelumnya gua lupain. Gas tanya lagi bos.", threadId, quote);
    return;
  }
  let retryQuestion = null;
  if (/^\/retry\b/.test(low)) {
    retryQuestion = await loadLastQuestion(env, chatKey);
    if (!retryQuestion) {
      await send(env, chatId,
        "Belum ada perintah sebelumnya di chat ini bos, kirim perintahnya dulu ya.",
        threadId, quote);
      return;
    }
  }

  if (chatType === "group") {
    const mentioned = botUsername && low.includes("@" + botUsername.toLowerCase());
    const commanded = /^\/(ai|tanya|retry)\b/.test(low);
    if (!mentioned && !commanded) return; // pesan grup biasa
  } else if (text.startsWith("/") && !/^\/(ai|tanya|retry)\b/.test(low)) {
    return; // perintah lain di DM, abaikan
  }

  let question = retryQuestion || cleanQuestion(text, botUsername);
  let media = null;
  if (rawMedia) {
    media = await resolveMedia(env, rawMedia);
    if (media) question = mediaPrompt(media, question || "");
    else if (!question) question = "User mengirim file tapi gagal gua ambil bos, coba kirim ulang.";
  }
  if (!question) {
    await send(env, chatId, "Tanya apa bos? Tulis pertanyaannya sekalian ya.", threadId, quote);
    return;
  }
  await saveLastQuestion(env, chatKey, question);
  // Live ala Muse/Telegram: typing di-refresh sepanjang otak
  // kerja + pesan progress di-edit (tool/status/teks parsial/
  // timer), final menggantikan pesan progress itu.
  // Typing sekali panggil dengan duration: server d2cat yang
  // me-refresh indikatornya (hemat subrequest invocation ini).
  const typingPayload = { chat_id: chatId, action: "typing", duration_ms: 6000 };
  if (threadId) typingPayload.message_thread_id = threadId;
  const progress = new LiveProgress(env, chatId, threadId, quote);
  const sendTyping = () => botCall(env, "sendChatAction", typingPayload).catch(() => {});
  sendTyping();
  const typingTimer = setInterval(sendTyping, 4000);
  const beatTimer = setInterval(() => progress.heartbeat(), 2000);
  let answer;
  try {
    // Deadline keras 10 menit (di bawah budget alarm DO server
    // 15 menit): apa pun yang terjadi, pesan progress HARUS
    // berakhir jadi final — bukan nyangkut "sedang bekerja"
    // selamanya. Lewat deadline: flush teks parsial + catatan.
    answer = await Promise.race([
      askBrain(env, chatKey, question, media,
        (ev) => progress.onEvent(ev)),
      sleep(600000).then(() => {
        const p = progress.partial.trim();
        return (p ? p + "\n\n" : "") +
          "Bos, kerjaannya lewat 10 menit dan gua stop nunggu di sini biar nggak nyangkut. " +
          "Proses di Hermes mungkin masih jalan; tanya lagi buat cek hasilnya.";
      }),
    ]);
  } catch (e) {
    console.log("Brain error:", e && e.message);
    answer = e && e.status
      ? `Otak gua lagi kena limit/error (HTTP ${e.status}) bos. Tunggu bentar, terus ketik /retry buat ulang perintah terakhir.`
      : "Ada error pas mikir bos, ketik /retry buat ulang perintah terakhir.";
  }
  clearInterval(beatTimer);
  clearInterval(typingTimer);
  botCall(env, "sendChatAction",
    { ...typingPayload, duration_ms: 0 }).catch(() => {});
  answer = stripLeakedToolCalls(answer) || answer;
  await progress.finish(answer);
  await deliverMentionedFiles(env, chatId, answer, threadId, quote);
}


// Diekspor buat harness tes di Node (tidak dipakai Pages).
export const _test = { splitText, stripLeakedToolCalls, extractLocalFiles, sendLocalFile, deliverMentionedFiles, cleanQuestion, handleMessage, buildReplyQuote, extractMedia, mediaPrompt, resolveMedia, parseHermesFrame, LiveProgress, loadHistory, saveHistory, saveLastQuestion, loadLastQuestion, botCall };

// ---- Long polling getUpdates ----
function loadEnvFile(file) {
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined)
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch (e) { /* file opsional */ }
}
export async function pollOnce(env, offset, timeoutSec) {
  const base = (env.D2CAT_API_BASE || "https://d2cat.pages.dev").replace(/\/$/, "");
  const url = `${base}/bot${env.BOT_TOKEN}/getUpdates?offset=${offset}&timeout=${timeoutSec}&limit=20`;
  const r = await fetch(url, { signal: AbortSignal.timeout((timeoutSec + 15) * 1000) });
  const data = await r.json().catch(() => ({}));
  if (!data.ok) {
    const e = new Error("getUpdates HTTP " + r.status + " " + (data.description || ""));
    e.status = data.error_code || r.status;
    throw e;
  }
  return data.result || [];
}
async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  loadEnvFile(path.join(here, ".env"));
  loadEnvFile("/root/.hermes/.env"); // GEMINI_API_KEY + API_SERVER_KEY
  const env = { ...process.env };
  if (!env.HERMES_API_KEY && env.API_SERVER_KEY) env.HERMES_API_KEY = env.API_SERVER_KEY;
  env.BOT_USERNAME = (env.BOT_USERNAME || "ddbot").replace(/^@/, "");
  for (const k of ["BOT_TOKEN", "GEMINI_API_KEY"])
    if (!env[k]) { console.error("env wajib kosong:", k); process.exit(1); }
  const offsetFile = env.OFFSET_FILE || path.join(here, "offset.json");
  let offset = 0;
  try { offset = JSON.parse(fs.readFileSync(offsetFile, "utf8")).offset || 0; } catch (e) {}
  const saveOffset = () => {
    try { fs.writeFileSync(offsetFile + ".tmp", JSON.stringify({ offset }), { mode: 0o600 });
      fs.renameSync(offsetFile + ".tmp", offsetFile); } catch (e) {}
  };
  // Webhook lama (Pages) harus mati dulu: getUpdates 409 selama aktif.
  if (env.DELETE_WEBHOOK_ON_START !== "0") {
    const r = await botCall(env, "deleteWebhook", { drop_pending_updates: env.DROP_PENDING_ON_START !== "0" }).catch((e) => ({ ok: false, description: e.message }));
    console.log("deleteWebhook:", r && r.ok ? "ok" : JSON.stringify(r).slice(0, 200));
  }
  const me = await botCall(env, "getMe", {}).catch(() => null);
  console.log("bot jalan:", me && me.result ? "@" + me.result.username : "(getMe gagal)",
    "| Hermes:", env.HERMES_API_URL || "http://127.0.0.1:8642", "| offset:", offset);
  const timeoutSec = Math.min(25, Math.max(1, Number(env.POLL_TIMEOUT_SEC || 25)));
  const queues = new Map(); // per chat: urut, antar chat paralel
  let stopping = false;
  for (const sig of ["SIGTERM", "SIGINT"])
    process.on(sig, () => { stopping = true; console.log(sig, "— berhenti sesudah poll ini"); });
  while (!stopping) {
    let updates;
    try { updates = await pollOnce(env, offset, timeoutSec); }
    catch (e) {
      console.log("poll gagal:", e.message, e.status === 409 ? "(webhook masih aktif!)" : "");
      await sleep(e.status === 409 ? 10000 : 3000);
      continue;
    }
    for (const upd of updates) {
      offset = Math.max(offset, (upd.update_id || 0) + 1);
      saveOffset();
      const msg = upd.message;
      if (!msg) continue;
      const key = String((msg.chat || {}).id || "") + "|" + (msg.message_thread_id || "");
      const prev = queues.get(key) || Promise.resolve();
      const job = prev.then(() => handleMessage(env, msg))
        .catch((e) => console.log("handle error:", e && e.message));
      queues.set(key, job);
      job.finally(() => { if (queues.get(key) === job) queues.delete(key); });
    }
  }
  await Promise.allSettled([...queues.values()]);
  console.log("bot berhenti bersih");
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  main().catch((e) => { console.error("fatal:", e && e.message); process.exit(1); });
