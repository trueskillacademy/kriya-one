#!/bin/sh
# Rebuild host/assets/u2-0.4.1-loopback.jar: the openatx uiautomator2 server jar (MIT, github.com/openatx/
# android-uiautomator-server-jar), tag 0.4.1 = commit 1ebbe916835be9be298e619ffb859ddf157d09d1, with ONE patch
# (loopback.patch): its HTTP JSON-RPC server binds 127.0.0.1 instead of every interface (upstream: NanoHTTPD(port) →
# 0.0.0.0, no authentication, executeShellCommand in its API). Built the way upstream's release workflow builds it
# (./gradlew assembleDebug; app-debug.apk is the jar). Since batch 16 the same patch also connects UiAutomation with
# FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES (InstrumentShellWrapper), so the phone's own accessibility services stay on
# and Android stops showing the "Tap a feature to start using it" chooser.
#
# Needs: git, curl, unzip, a JDK 17 (JAVA_HOME) and an Android SDK with platforms;android-34 and build-tools;30.0.3
# (ANDROID_HOME). Nothing is installed system-wide: give a scratch folder as $1 (default ./u2-build).
# On linux/arm64 the SDK's aidl/aapt2 are x86_64: with qemu-user binfmt, set QEMU_LD_PREFIX to an x86_64 sysroot
# (libc6, libstdc++6, libgcc-s1, zlib1g amd64 .debs extracted, plus lib64/ld-linux-x86-64.so.2).
#
# Reproducible: two builds give the same bytes as the committed jar (sha256 in host/u2/README.md).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=${1:-$PWD/u2-build}
: "${JAVA_HOME:?set JAVA_HOME to a JDK 17}"
: "${ANDROID_HOME:?set ANDROID_HOME to an Android SDK (platforms;android-34, build-tools;30.0.3)}"
mkdir -p "$work"
src="$work/android-uiautomator-server-jar"
[ -d "$src" ] || git clone -q https://github.com/openatx/android-uiautomator-server-jar.git "$src"
cd "$src"
git fetch -q --tags
git checkout -q -f 1ebbe916835be9be298e619ffb859ddf157d09d1
git apply "$here/loopback.patch"
grep -q 'super("127.0.0.1", port);' app/src/main/java/com/wetest/uia2/stub/AutomatorHttpServer.java
grep -q 'flags |= UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES;' uicore/src/main/java/uiautomator/InstrumentShellWrapper.java
echo "sdk.dir=$ANDROID_HOME" > local.properties
GRADLE_USER_HOME=${GRADLE_USER_HOME:-$work/gradle-home} ./gradlew --no-daemon -q assembleDebug
git checkout -q -- app/src/main/java/com/wetest/uia2/stub/AutomatorHttpServer.java uicore/src/main/java/uiautomator/InstrumentShellWrapper.java
cp app/build/outputs/apk/debug/app-debug.apk "$work/u2-0.4.1-loopback.jar"
sha256sum "$work/u2-0.4.1-loopback.jar" 2>/dev/null || shasum -a 256 "$work/u2-0.4.1-loopback.jar"
echo "copy it to host/assets/u2-0.4.1-loopback.jar and update the sha256 in host/u2/README.md"
