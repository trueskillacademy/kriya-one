#!/bin/sh
# Bootstrap everything build-u2.sh needs into a scratch folder, without installing anything system-wide, then run it.
# $1 = scratch folder (default ./u2-build). It gets: a Temurin JDK 17 for this machine's arch (api.adoptium.net), the
# Android SDK (cmdline-tools 11076708, platforms;android-34, build-tools;30.0.3), a Gradle home, the upstream clone
# and the output jar. Needs git, curl, unzip, tar; on a non-x86_64 machine also Docker and qemu-user binfmt with
# flag F (the SDK's aidl/aapt2 are x86_64 only): their x86_64 libraries are copied out of a local linux/amd64 image
# ($SYSROOT_IMAGE, default eclipse-temurin:17-jdk pulled for amd64) into $1/sysroot and used via QEMU_LD_PREFIX.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mkdir -p "${1:-$PWD/u2-build}" && cd "${1:-$PWD/u2-build}" && pwd)
case $(uname -m) in aarch64|arm64) arch=aarch64 ;; x86_64|amd64) arch=x64 ;; *) echo "unsupported arch" >&2; exit 1 ;; esac
jdk="$work/jdk17"
if [ ! -x "$jdk/bin/java" ]; then
  curl -fsSL -o "$work/jdk17.tar.gz" "https://api.adoptium.net/v3/binary/latest/17/ga/linux/$arch/jdk/hotspot/normal/eclipse"
  rm -rf "$jdk" && mkdir -p "$jdk" && tar -xzf "$work/jdk17.tar.gz" -C "$jdk" --strip-components=1
fi
sdk="$work/sdk"
if [ ! -x "$sdk/cmdline-tools/latest/bin/sdkmanager" ]; then
  curl -fsSL -o "$work/cmdline-tools.zip" https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
  mkdir -p "$sdk/cmdline-tools" && rm -rf "$sdk/cmdline-tools/latest" "$sdk/cmdline-tools/cmdline-tools"
  (cd "$sdk/cmdline-tools" && unzip -q "$work/cmdline-tools.zip" && mv cmdline-tools latest)
fi
export JAVA_HOME="$jdk" ANDROID_HOME="$sdk" GRADLE_USER_HOME="${GRADLE_USER_HOME:-$work/gradle-home}"
# Java tries IPv6 first and does not fall back (curl does): on a network where IPv6 times out the Gradle download hangs
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:--Djava.net.preferIPv4Stack=true}"
[ -d "$sdk/platforms/android-34" ] && [ -d "$sdk/build-tools/30.0.3" ] ||
  yes | "$sdk/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$sdk" "platforms;android-34" "build-tools;30.0.3" >/dev/null
if [ "$arch" != x64 ]; then
  if [ ! -e "$work/sysroot/lib64/ld-linux-x86-64.so.2" ]; then
    simg=${SYSROOT_IMAGE:-eclipse-temurin:17-jdk}
    { [ "$(docker image inspect --platform linux/amd64 -f '{{.Architecture}}' "$simg" 2>/dev/null)" = amd64 ] ||
      [ "$(docker image inspect -f '{{.Architecture}}' "$simg" 2>/dev/null)" = amd64 ]; } ||
      { echo "$simg is not a local linux/amd64 image; pull one (docker pull --platform linux/amd64 ...)" >&2; exit 1; }
    cid=$(docker create --platform linux/amd64 "$simg")
    rm -rf "$work/sysroot" && mkdir -p "$work/sysroot"
    docker export "$cid" | tar -x -C "$work/sysroot" lib lib64 usr/lib64 usr/lib/x86_64-linux-gnu 2>/dev/null || true
    docker rm -f "$cid" >/dev/null
    [ -e "$work/sysroot/lib64/ld-linux-x86-64.so.2" ] || { echo "no x86_64 sysroot" >&2; exit 1; }
  fi
  export QEMU_LD_PREFIX="$work/sysroot"
fi
sh "$here/build-u2.sh" "$work"
