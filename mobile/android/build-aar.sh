#!/usr/bin/env bash
# Run after npm run build:android. The standalone Kotlin AAR has no React Native dependency.
set -euo pipefail
cd "$(dirname "$0")/.."
compiler=${KOTLINC:-kotlinc}
android_jar=${ANDROID_JAR:-${ANDROID_HOME:-}/platforms/android-37/android.jar}
command -v "$compiler" >/dev/null || { echo 'Install kotlinc or set KOTLINC to its executable.' >&2; exit 1; }
[[ -f "$android_jar" ]] || { echo 'Set ANDROID_HOME to an SDK with platform 37, or set ANDROID_JAR.' >&2; exit 1; }

version=$(node -p 'require("./package.json").version')
output="../release-assets/mobile-v$version/funcs-$version.aar"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/funcs-aar.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/classes" "$tmp/aar/META-INF/funcs"
for abi in arm64-v8a x86_64; do
  lib="dist/jniLibs/$abi/libfuncs_native.so"
  [[ -s "$lib" ]] || { echo "Missing $lib. Run npm run build:android first." >&2; exit 1; }
  mkdir -p "$tmp/aar/jni/$abi"
  cp "$lib" "$tmp/aar/jni/$abi/"
done

"$compiler" -classpath "$android_jar" -jvm-target 17 -module-name funcs \
  android/src/main/java/com/rosswaycaster/funcs/FuncsEngine.kt -d "$tmp/classes"
cat >"$tmp/aar/AndroidManifest.xml" <<'EOF'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.rosswaycaster.funcs">
    <uses-sdk android:minSdkVersion="24" />
</manifest>
EOF
touch "$tmp/aar/R.txt"
cp android/src/main/consumer-rules.pro "$tmp/aar/proguard.txt"
cp LICENSE NOTICES.txt THIRD_PARTY.txt "$tmp/aar/META-INF/funcs/"

# Exclude host-specific manifests and timestamps from both archives.
archive=(jar --create --no-manifest --date=2000-01-01T00:00:00Z)
"${archive[@]}" --file "$tmp/aar/classes.jar" -C "$tmp/classes" .
"${archive[@]}" --file "$tmp/funcs.aar" -C "$tmp/aar" .
mkdir -p "$(dirname "$output")"
mv "$tmp/funcs.aar" "$output"
echo "$output"
