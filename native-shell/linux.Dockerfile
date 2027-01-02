# What native-shell/build-linux.sh builds in. Ubuntu 22.04 on purpose: a program built there also starts on every newer
# Linux. Nothing of it gets into the program but the compiled code.
FROM ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f AS build
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      ca-certificates curl build-essential pkg-config file \
      libgtk-3-dev libwebkit2gtk-4.1-dev libasound2-dev libxdo-dev libssl-dev >/dev/null \
  && rm -rf /var/lib/apt/lists/*
ARG RUST_VERSION
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN set -e; m="$(uname -m)"; \
  case "$m" in \
    x86_64) sum=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13 ;; \
    aarch64) sum=62688ed6e38d7331725d3d7d6029811188350be85d74f07f6edf22929a8a9125 ;; \
    *) echo "no build for $m"; exit 1 ;; \
  esac; \
  curl -fsSLo /tmp/rustup-init "https://static.rust-lang.org/rustup/archive/1.29.4/$m-unknown-linux-gnu/rustup-init"; \
  echo "$sum  /tmp/rustup-init" | sha256sum -c -; \
  chmod +x /tmp/rustup-init; \
  /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain "$RUST_VERSION"; \
  rm /tmp/rustup-init

# The build, and a screen nobody sees, to try the program on the oldest Linux it is for.
FROM build AS try
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      xvfb xdotool dbus dbus-x11 procps fonts-dejavu-core libayatana-appindicator3-1 >/dev/null \
  && rm -rf /var/lib/apt/lists/*
