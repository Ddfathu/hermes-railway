# Toolchain di mesin Railway ini (sudah terpasang, tinggal pakai)

- JDK 17: /opt/jdk17 (JAVA_HOME), java/javac/keytool di PATH
- Kotlin: /opt/kotlin, kotlinc di PATH, stdlib /opt/kotlin/lib/kotlin-stdlib.jar
- Android SDK: /opt/android-sdk (ANDROID_HOME), platform android-34, build-tools 34.0.0
  (aapt2, d8, apksigner, zipalign di PATH), cmdline-tools (sdkmanager), platform-tools (adb)
- Gradle 8.7: /opt/gradle, gradle di PATH (pakai --no-daemon)
- Chromium: /usr/bin/chromium-browser (symlink ke chromium), CHROME_BIN ter-set,
  browser tool Hermes sudah diarahkan ke situ di config.yaml
- git, node, go, ffmpeg, zip/unzip, curl, wget, jq, ripgrep, build-essential, python3 + uv
- Smoke test build APK kecil: /usr/local/bin/smoke-apk-build
  (kotlinc -> d8 -> aapt2 link -> zipalign -> apksigner, cetak APK_BUILD_SMOKE_OK)
- Template harness: /data/harness/harness.py + README.md
  (harness = script tes lokal mock/stub, assertion eksplisit, PASS/FAIL per kasus,
  exit 0 hanya kalau semua lolos; jangan klaim tes emulator kalau cuma harness lokal)
- Panduan d2browser relay: panduan-d2browser-untuk-hermes.txt di HERMES_HOME
  (token relay di file itu placeholder <RELAY_TOKEN>, jangan commit/cetak token aslinya)
- Data persisten di /data (volume). Kerja/build taruh di /data biar tidak hilang redeploy.
