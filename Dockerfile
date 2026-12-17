FROM python:3.14-slim

# ---- base tools: git/node/go/ffmpeg/chromium/dll, semua siap sejak nyala ----
RUN apt-get update && apt-get install -y --no-install-recommends \
      nodejs npm git curl wget ca-certificates procps \
      golang-go ffmpeg zip unzip xz-utils jq ripgrep \
      build-essential pkg-config \
      chromium fonts-liberation \
    && ln -sf /usr/bin/chromium /usr/bin/chromium-browser \
    && ln -sf /usr/bin/chromium /usr/bin/google-chrome \
    && rm -rf /var/lib/apt/lists/*

# ---- JDK 17 (Temurin) ----
ENV JAVA_HOME=/opt/jdk17
RUN curl -fsSL -o /tmp/jdk.tar.gz \
      "https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.13%2B11/OpenJDK17U-jdk_x64_linux_hotspot_17.0.13_11.tar.gz" \
    && mkdir -p /opt/jdk17 && tar -xzf /tmp/jdk.tar.gz -C /opt/jdk17 --strip-components=1 \
    && rm /tmp/jdk.tar.gz

# ---- Kotlin compiler ----
RUN curl -fsSL -o /tmp/kotlin.zip \
      "https://github.com/JetBrains/kotlin/releases/download/v2.0.21/kotlin-compiler-2.0.21.zip" \
    && unzip -q /tmp/kotlin.zip -d /opt && mv /opt/kotlinc /opt/kotlin \
    && rm /tmp/kotlin.zip

# ---- Gradle 8.7 ----
RUN curl -fsSL -o /tmp/gradle.zip \
      "https://services.gradle.org/distributions/gradle-8.7-bin.zip" \
    && unzip -q /tmp/gradle.zip -d /opt && mv /opt/gradle-8.7 /opt/gradle \
    && rm /tmp/gradle.zip

# ---- Android SDK: cmdline-tools + platform 34 + build-tools 34.0.0 ----
ENV ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk
RUN mkdir -p /opt/android-sdk/cmdline-tools \
    && curl -fsSL -o /tmp/cmdtools.zip \
      "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip" \
    && unzip -q /tmp/cmdtools.zip -d /opt/android-sdk/cmdline-tools \
    && mv /opt/android-sdk/cmdline-tools/cmdline-tools /opt/android-sdk/cmdline-tools/latest \
    && rm /tmp/cmdtools.zip \
    && yes | /opt/android-sdk/cmdline-tools/latest/bin/sdkmanager --licenses >/dev/null 2>&1 || true \
    && /opt/android-sdk/cmdline-tools/latest/bin/sdkmanager \
         "platforms;android-34" "build-tools;34.0.0" "platform-tools"

ENV PATH=/opt/jdk17/bin:/opt/kotlin/bin:/opt/gradle/bin:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/build-tools/34.0.0:/opt/android-sdk/platform-tools:$PATH \
    CHROME_BIN=/usr/bin/chromium-browser \
    CHROMIUM_PATH=/usr/bin/chromium-browser \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser \
    GRADLE_USER_HOME=/data/.gradle

# ---- Hermes ----
RUN git clone --depth 1 https://github.com/NousResearch/hermes-agent /opt/hermes-agent \
    && pip install --no-cache-dir uv \
    && cd /opt/hermes-agent && uv pip install --system --break-system-packages -e '.[all]'

WORKDIR /app
COPY bot/ /app/bot/
COPY hermes-home/ /app/hermes-home-seed/
COPY entrypoint.sh /app/entrypoint.sh
COPY proxy.mjs /app/proxy.mjs
COPY apply-setup.mjs /app/apply-setup.mjs
COPY smoke-apk.sh /usr/local/bin/smoke-apk-build
RUN chmod +x /app/entrypoint.sh /usr/local/bin/smoke-apk-build

# ---- verifikasi toolchain + smoke build APK saat image build ----
RUN java -version 2>&1 | head -1 \
    && kotlinc -version 2>&1 | head -1 \
    && aapt2 version \
    && apksigner --version \
    && go version && node --version && git --version \
    && ffmpeg -version 2>&1 | head -1 \
    && chromium --version \
    && gradle --version --no-daemon 2>/dev/null | grep -E '^Gradle' \
    && /usr/local/bin/smoke-apk-build

CMD ["/app/entrypoint.sh"]
