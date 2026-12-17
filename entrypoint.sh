#!/bin/sh
set -e
export PYTHONUNBUFFERED=1
export HERMES_HOME=/data/.hermes
export CHROME_BIN=/usr/bin/chromium-browser CHROMIUM_PATH=/usr/bin/chromium-browser
mkdir -p "$HERMES_HOME" /data/bot /data/harness
[ -f "$HERMES_HOME/config.yaml" ] || cp -r /app/hermes-home-seed/. "$HERMES_HOME/"
# selalu segarkan panduan + harness + daftar toolchain (volume lama ikut dapat)
cp -f /app/hermes-home-seed/panduan-d2browser-untuk-hermes.txt "$HERMES_HOME/" 2>/dev/null || true
cp -f /app/hermes-home-seed/TOOLS-RAILWAY.md "$HERMES_HOME/" 2>/dev/null || true
cp -rf /app/hermes-home-seed/harness/. /data/harness/ 2>/dev/null || true
mkdir -p "$HERMES_HOME/harness" && cp -rf /app/hermes-home-seed/harness/. "$HERMES_HOME/harness/" 2>/dev/null || true
# pastikan browser tool Hermes menunjuk Chromium yang terpasang
sed -i 's|executable_path:.*|executable_path: /usr/bin/chromium-browser|' "$HERMES_HOME/config.yaml" 2>/dev/null || true
echo "== toolchain =="
java -version 2>&1 | head -1 || true
kotlinc -version 2>&1 | head -1 || true
aapt2 version 2>/dev/null || true
echo "apksigner $(apksigner --version 2>/dev/null || echo '?')"
go version 2>/dev/null || true
echo "node $(node --version 2>/dev/null) git $(git --version 2>/dev/null | awk '{print $3}')"
ffmpeg -version 2>&1 | head -1 || true
chromium --version 2>/dev/null || true
echo "== toolchain ok =="
node /app/apply-setup.mjs 2>/dev/null || true
[ -f /data/setup.env.sh ] && . /data/setup.env.sh
# API_SERVER_KEY dari Railway variable menang; file volume hanya cadangan
# bila variable belum dipasang (key lama hasil generate di volume).
if [ -z "$API_SERVER_KEY" ]; then
  if [ ! -f /data/api-server-key ]; then head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > /data/api-server-key; fi
  export API_SERVER_KEY="$(cat /data/api-server-key)"
fi
export API_SERVER_ENABLED=true API_SERVER_HOST=0.0.0.0 API_SERVER_PORT=8642
printf 'GEMINI_LB_CLIENT_KEY=%s\nBRAIN_API_KEY=%s\nGEMINI_API_KEY=%s\nAPI_SERVER_KEY=%s\n' "$GEMINI_LB_CLIENT_KEY" "${BRAIN_API_KEY:-$GEMINI_LB_CLIENT_KEY}" "$GEMINI_API_KEY" "$API_SERVER_KEY" > "$HERMES_HOME/.env"
chmod 600 "$HERMES_HOME/.env"
hermes gateway run &
cd /data/bot && HERMES_API_KEY="$API_SERVER_KEY" BOT_USERNAME=d2catsmol_bot HISTORY_FILE=/data/bot/history.json OFFSET_FILE=/data/bot/offset.json node /app/bot/bot.mjs &
# proxy publik di $PORT: /health + /v1/* -> 127.0.0.1:8642 (lihat proxy.mjs)
exec node /app/proxy.mjs
