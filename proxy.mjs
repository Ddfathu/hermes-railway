// Proxy publik Railway ($PORT) -> Hermes API server lokal (127.0.0.1:8642).
// Hanya /health dan /v1/* yang diteruskan (method, header selain host,
// body, dan respons streaming apa adanya); path lain 404.
// Sebelumnya proxy ini mengabaikan req.url dan selalu mengambil /health,
// sehingga API OpenAI-compatible /v1/* tidak terjangkau dari luar.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';

const upstreamPort = Number(process.env.HERMES_API_PORT || 8642);
const listenPort = Number(process.env.PORT || 8080);


function setupPage(msg=''){return `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Hermes Setup</title><style>body{font-family:sans-serif;max-width:560px;margin:24px auto;padding:0 16px}label{display:block;margin:14px 0 4px;font-weight:600}input{width:100%;padding:10px;box-sizing:border-box}button{margin-top:18px;padding:12px 20px;background:#6c3df4;color:#fff;border:0;border-radius:8px}</style><h2>🧠 Hermes Setup</h2><p>${msg}</p><form method=POST action=/setup>
<label>Admin Password</label><input type=password name=admin required>
<label>Brain Base URL (OpenAI-compatible)</label><input name=baseUrl placeholder="https://api.openai.com/v1">
<label>Brain API Key</label><input type=password name=apiKey placeholder="sk-...">
<label>Model</label><input name=model placeholder="gemini-3.5-flash-lite">
<label>Gemini API Key (fallback bot, opsional)</label><input type=password name=geminiKey>
<label>Bot Token (d2cat/Telegram-style, opsional)</label><input type=password name=botToken>
<label>Bot Username</label><input name=botUsername placeholder="mybot">
<button>Simpan</button></form><p>Setelah simpan: restart service di Railway agar otak/bot baru aktif. Nilai disimpan di volume /data/setup.json (chmod 600), tidak pernah masuk repo.</p>`}
function handleSetup(req,res){
 if(!process.env.ADMIN_PASSWORD){res.writeHead(403,{'content-type':'text/html'});res.end('<h3>Setup nonaktif: set env ADMIN_PASSWORD dulu di Railway Variables.</h3>');return}
 if(req.method==='GET'){res.writeHead(200,{'content-type':'text/html;charset=utf-8'});res.end(setupPage());return}
 let b='';req.on('data',c=>b+=c);req.on('end',()=>{
  const q=new URLSearchParams(b);
  const a=Buffer.from(q.get('admin')||''),e=Buffer.from(process.env.ADMIN_PASSWORD);
  if(a.length!==e.length||!crypto.timingSafeEqual(a,e)){res.writeHead(401,{'content-type':'text/html'});res.end(setupPage('❌ Password salah'));return}
  let old={};try{old=JSON.parse(fs.readFileSync('/data/setup.json','utf8'))}catch{}
  for(const k of ['baseUrl','apiKey','model','geminiKey','botToken','botUsername']){const v=(q.get(k)||'').trim();if(v)old[k]=v}
  fs.mkdirSync('/data',{recursive:true});fs.writeFileSync('/data/setup.json',JSON.stringify(old),{mode:0o600});
  res.writeHead(200,{'content-type':'text/html;charset=utf-8'});res.end(setupPage('✅ Tersimpan. Restart service di Railway untuk menerapkan.'));
 });
}

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    pathname = '';
  }
  if (pathname === '/setup') { handleSetup(req,res); return; }
  if (pathname !== '/health' && !pathname.startsWith('/v1/')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"not found"}');
    return;
  }
  const headers = { ...req.headers };
  delete headers.host;
  delete headers.connection;
  const upstream = http.request(
    {
      host: '127.0.0.1',
      port: upstreamPort,
      method: req.method,
      path: req.url,
      headers,
    },
    (up) => {
      const outHeaders = { ...up.headers };
      delete outHeaders.connection;
      delete outHeaders['transfer-encoding'];
      res.writeHead(up.statusCode || 502, outHeaders);
      up.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(503, { 'content-type': 'application/json' });
    }
    res.end('{"status":"starting"}');
  });
  req.pipe(upstream);
});

server.listen(listenPort, () => {
  console.log(`proxy /health + /v1/* -> 127.0.0.1:${upstreamPort} on :${listenPort}`);
});
// ---- /setup UI (admin password env ADMIN_PASSWORD) ----
