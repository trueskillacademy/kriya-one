#!/usr/bin/env bash
# upa starts this for the canvas app with $PORT set.
cd "$(dirname "$0")" || exit 1
exec node server.mjs
