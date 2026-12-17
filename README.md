# hermes-railway

Hermes Agent + bot chat (d2cat/Telegram-style long polling) siap deploy di Railway.
Image sudah berisi toolchain lengkap sejak nyala: JDK 17, kotlinc, Android SDK 34
(aapt2/d8/apksigner/zipalign), Gradle, Chromium, git, node, go, ffmpeg — bot bisa
build APK dan browsing tanpa install manual.

> Repo ini publik dan **tidak berisi API key/token siapa pun**. Semua key diisi
> lewat Railway Variables atau halaman `/setup`, tersimpan di volume kamu sendiri.

## Install di Railway

1. Fork/clone repo ini, lalu di Railway: **New Project → Deploy from GitHub repo**.
2. Railway membaca `Dockerfile` otomatis. Build pertama ±7 menit (Chromium + Android SDK).
3. Tambahkan **Volume** ke service, mount path: `/data` (data Hermes, bot, setup persisten di sini).
4. Di **Settings → Networking**: Generate Domain. Port publik mengikuti env `PORT`
   dari Railway (proxy meneruskan `/health`, `/v1/*`, `/setup` ke Hermes lokal :8642).
   Jangan set `PORT` manual kecuali tahu yang kamu lakukan.
5. Isi Variables (lihat bawah), lalu Redeploy.
6. Cek `https://<domain-kamu>/health` → `{"status":"ok",...}`.

## Pengaturan port

| Port | Fungsi |
|---|---|
| `$PORT` (dari Railway) | Publik: `/health`, `/v1/*` (API OpenAI-compatible Hermes), `/setup` |
| `8642` | API server Hermes lokal di dalam container (tidak diekspos langsung) |

API dari luar: `POST https://<domain>/v1/chat/completions` dengan
`Authorization: Bearer <API_SERVER_KEY>`, model `hermes-agent`.

## Isi otak Hermes (2 cara)

### Cara 1 — halaman /setup (manual, tanpa utak-atik env)
1. Set Variable `ADMIN_PASSWORD` (password pilihanmu) lalu redeploy.
2. Buka `https://<domain>/setup`, isi: Brain Base URL (OpenAI-compatible),
   Brain API Key, Model, plus opsional Gemini API Key & Bot Token/Username.
3. Simpan → **Restart service** di Railway. Nilai tersimpan di `/data/setup.json`
   (chmod 600) di volume kamu, tidak masuk repo.

### Cara 2 — Railway Variables
| Variable | Wajib | Keterangan |
|---|---|---|
| `ADMIN_PASSWORD` | untuk /setup | Password halaman setup |
| `BRAIN_API_KEY` | ya* | API key otak (provider OpenAI-compatible) |
| `GEMINI_LB_CLIENT_KEY` | alternatif | Key gateway Gemini load-balance (dipakai bila BRAIN_API_KEY kosong) |
| `GEMINI_API_KEY` | untuk bot | Fallback bot + vision |
| `BOT_TOKEN` | untuk bot | Token bot d2cat/Telegram-style |
| `BOT_USERNAME` | untuk bot | Username bot tanpa @ |
| `API_SERVER_KEY` | opsional | Key API Hermes dari luar; kosong = digenerate & disimpan di volume |

\* Otak default di `hermes-home/config.yaml` provider `custom`
(base_url/model bisa diganti di file itu atau lewat /setup).

## Struktur
- `Dockerfile` — image lengkap (Hermes upstream + toolchain APK/browser)
- `entrypoint.sh` — seed config ke volume, terapkan setup, nyalakan gateway+bot+proxy
- `proxy.mjs` — proxy publik `$PORT` + halaman `/setup`
- `apply-setup.mjs` — terapkan `/data/setup.json` ke env/config saat start
- `bot/` — bot long-polling
- `hermes-home/` — seed config/skills/SOUL (tanpa secret, tanpa memori pribadi)
- `smoke-apk.sh` — bukti toolchain: build APK contoh saat image build

## Catatan keamanan
Bot ini menjalankan Hermes dengan tool terminal penuh di container-nya.
Siapa pun yang bisa chat bot / memegang `API_SERVER_KEY` bisa menjalankan
perintah di container. Jaga token & key, set `ADMIN_PASSWORD` yang kuat,
dan jangan commit file `.env`/`setup.json` (sudah di-.gitignore).
