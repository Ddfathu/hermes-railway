#!/bin/sh
# Smoke test: build a tiny signed APK with kotlinc + aapt2 + d8 + zipalign + apksigner.
# Proves the APK toolchain in this image actually works end to end.
set -eu
ANDROID_JAR="${ANDROID_HOME:-/opt/android-sdk}/platforms/android-34/android.jar"
WORK="$(mktemp -d /tmp/apk-smoke.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/src/com/example/smoke" "$WORK/dex"

cat > "$WORK/AndroidManifest.xml" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.smoke">
    <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34"/>
    <application android:label="Smoke" android:theme="@android:style/Theme.Material.NoActionBar">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN"/>
                <category android:name="android.intent.category.LAUNCHER"/>
            </intent-filter>
        </activity>
    </application>
</manifest>
EOF

cat > "$WORK/src/com/example/smoke/MainActivity.kt" <<'EOF'
package com.example.smoke
import android.app.Activity
import android.os.Bundle
import android.widget.TextView
class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(TextView(this).apply { text = "smoke ok" })
    }
}
EOF

kotlinc -cp "$ANDROID_JAR" -d "$WORK/classes.jar" "$WORK/src/com/example/smoke/MainActivity.kt"
d8 --lib "$ANDROID_JAR" --min-api 24 --output "$WORK/dex" "$WORK/classes.jar" /opt/kotlin/lib/kotlin-stdlib.jar
aapt2 link -I "$ANDROID_JAR" --manifest "$WORK/AndroidManifest.xml" \
  --min-sdk-version 24 --target-sdk-version 34 -o "$WORK/unsigned.apk"
python3 - "$WORK/unsigned.apk" "$WORK/dex/classes.dex" <<'PYEOF'
import sys, zipfile
apk, dex = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(apk, "a", zipfile.ZIP_DEFLATED) as z:
    z.write(dex, "classes.dex")
PYEOF
zipalign -f 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"
keytool -genkeypair -keystore "$WORK/debug.keystore" -storepass android -keypass android \
  -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1
apksigner sign --ks "$WORK/debug.keystore" --ks-pass pass:android --key-pass pass:android \
  --out "$WORK/smoke.apk" "$WORK/aligned.apk"
apksigner verify "$WORK/smoke.apk"
aapt2 dump badging "$WORK/smoke.apk" | head -1
SIZE=$(stat -c%s "$WORK/smoke.apk")
echo "APK_BUILD_SMOKE_OK size=${SIZE} bytes"
