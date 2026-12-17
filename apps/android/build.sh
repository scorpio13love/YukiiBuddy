#!/bin/sh
# Run at repository root with Android SDK 35, JDK 17 and pnpm dependencies.
set -eu
sdk="${ANDROID_HOME:?Set ANDROID_HOME}"
tools="$sdk/build-tools/35.0.0"
api="$sdk/platforms/android-35/android.jar"
out=dist/android
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$out" "$work/assets" "$work/classes" "$work/dex" "$work/res/drawable-nodpi"
cp apps/web/brand.png "$work/res/drawable-nodpi/"
"$tools/aapt2" compile --dir "$work/res" -o "$work/res.zip"
node --input-type=module -e "import {browserScript} from './packages/client/src/browser.mjs'; process.stdout.write(browserScript())" > "$work/assets/session-stream.js"
cp THIRD_PARTY_NOTICES.md THIRD_PARTY_LICENSES.txt LICENSE "$work/assets/"
cp apps/mobile/phone.css apps/mobile/phone.js apps/android/transport.js "$work/assets/"
cp node_modules/markdown-it/dist/browser/markdown-it.umd.min.js "$work/assets/markdown.js"
sed 's|<script src="/markdown.js"|<script src="/transport.js"></script><script src="/markdown.js"|' apps/mobile/index.html >"$work/assets/index.html"
javac -encoding UTF-8 --release 8 -classpath "$api" -d "$work/classes" apps/android/src/dev/yukii/mobile/*.java
jar cf "$work/app.jar" -C "$work/classes" .
"$tools/d8" --min-api 28 --lib "$api" --output "$work/dex" "$work/app.jar"
"$tools/aapt2" link -I "$api" --manifest apps/android/AndroidManifest.xml -A "$work/assets" "$work/res.zip" -o "$work/app.apk"
jar uf "$work/app.apk" -C "$work/dex" classes.dex
"$tools/zipalign" -f 4 "$work/app.apk" "$out/YukiiBuddy-unsigned.apk"
