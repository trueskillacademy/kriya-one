#!/bin/bash
# layer-scan.sh <image> <out.txt>: the licensing gate on a built Kriya One image (docs/RELEASING.md): every layer's
# entries for Claude Code / agy / Antigravity paths and for eSpeak NG (paths containing "espeak"), the eSpeak NG code
# symbols in every js/wasm/json/html file under /opt/upa, build leftovers under /opt/upa (.ci-local/, dist/, coverage/,
# .git), and in the image: `command -v claude agy codex` and ffmpeg (THIRD_PARTY_LICENSES.md, "ffmpeg": Ubuntu's
# package, with its copyright file). Exit 1 when a proprietary CLI, eSpeak NG code or a leftover is found, or ffmpeg
# isn't the distro package.
set -euo pipefail
img=${1:?image}; out=${2:?out}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/layerscan.XXXXXX"); trap 'rm -rf "$tmp"' EXIT
docker save "$img" -o "$tmp/img.tar"
mkdir "$tmp/x" && tar -xf "$tmp/img.tar" -C "$tmp/x"
python3 -I - "$tmp/x" > "$out" <<'EOF'
import json, os, re, sys, tarfile
root = sys.argv[1]
man = json.load(open(os.path.join(root, 'manifest.json')))[0]
layers = man['Layers']
bad_path = re.compile(r'(@anthropic-ai/claude-code|(^|/)bin/claude$|(^|/)bin/agy$|antigravity)', re.I)
espeak_path = re.compile(r'espeak', re.I)
leftover = re.compile(r'^opt/upa/(\.ci-local|dist|coverage|\.git|node_modules/\.cache)/')
left = []
code = re.compile(rb'(espeak_[A-Za-z]+\(|_espeak_[A-Za-z]+|synthesize_ipa|espeak-ng-data)')
entries = 0; scanned = 0; hits = []; esp = []; codehits = []
for l in layers:
    with tarfile.open(os.path.join(root, l)) as t:
        for m in t:
            entries += 1
            n = m.name
            # Python's standard library has an easter-egg module antigravity.py (xkcd 353): not Google's CLI.
            if bad_path.search(n) and not re.search(r'python3[.0-9]*/(__pycache__/)?antigravity(\.cpython-[0-9]+)?\.pyc?$', n): hits.append((l[:30], n))
            if espeak_path.search(n): esp.append((l[:30], n))
            if leftover.search(n): left.append((l[:30], n))
            if m.isfile() and n.startswith('opt/upa/') and n.rsplit('.', 1)[-1] in ('js', 'mjs', 'wasm', 'json', 'html'):
                scanned += 1
                data = t.extractfile(m).read()
                if code.search(data): codehits.append((l[:30], n))
print(f'layers {len(layers)}, entries {entries}, js/wasm/json/html files under /opt/upa scanned {scanned}')
print('claude-code / agy / antigravity paths:', hits or 'NONE')
print(f"paths containing 'espeak' in any layer: {len(esp)}", esp[:20])
allowed = {'opt/upa/scripts/build-voice-vendor.mjs'}
print('eSpeak NG code (espeak_*, synthesize_ipa, espeak-ng-data) under /opt/upa:', codehits or 'NONE')
real = [h for h in codehits if h[1] not in allowed]
print('eSpeak NG code hits other than the build script\'s licence-gate regex:', real or 'NONE')
print(f'build leftovers under /opt/upa (.ci-local, dist, coverage, .git): {len(left)}', left[:10])
print('VERDICT', 'FAIL' if (hits or esp or real or left) else 'PASS')
EOF
docker run --rm --entrypoint sh "$img" -c 'for c in claude agy codex; do p=$(command -v $c) && echo "$c: $p" || echo "$c: absent"; done; codex --version 2>/dev/null; ls /usr/local/lib/node_modules
  echo "ffmpeg: $(command -v ffmpeg) $(dpkg-query -W -f "\${Package} \${Version}" ffmpeg 2>/dev/null) owner=$(dpkg -S "$(readlink -f "$(command -v ffmpeg)")" 2>/dev/null | cut -d: -f1)"
  cfg=$(ffmpeg -hide_banner -version 2>/dev/null | sed -n "s/^configuration: //p")
  echo "ffmpeg configuration: $(printf "%s" "$cfg" | grep -oE -- "--enable-(gpl|version3|nonfree)" | sort -u | tr "\n" " ")"
  echo "ffmpeg encoders used by Kriya One: $(ffmpeg -hide_banner -encoders 2>/dev/null | grep -oE " (libmp3lame|aac|libopus|pcm_s16le|mjpeg) " | tr -d " " | sort -u | tr "\n" " ")"
  for f in ffmpeg libmp3lame0 libavcodec60; do [ -s /usr/share/doc/$f/copyright ] && echo "copyright file: /usr/share/doc/$f/copyright" || echo "copyright file MISSING: $f"; done' >> "$out" 2>&1
# Another architecture under emulation (QEMU) may not run ffmpeg at all: read the configuration string its libavutil
# carries, from a created (never started) container.
if grep -q '^ffmpeg configuration: $' "$out"; then
  arch=$(docker image inspect "$img" --format '{{.Architecture}}')
  case $arch in amd64) tri=x86_64-linux-gnu ;; arm64) tri=aarch64-linux-gnu ;; *) tri=$arch-linux-gnu ;; esac
  c=$(docker create --platform "linux/$arch" "$img")
  cfg=$(docker cp -L "$c:/usr/lib/$tri/libavutil.so.58" - 2>/dev/null | tar -xO 2>/dev/null | grep -aoE -- "--prefix=/usr [^[:cntrl:]]*" | head -1)
  docker rm "$c" >/dev/null
  flags=$(printf "%s" "$cfg" | grep -oE -- "--enable-(gpl|version3|nonfree)" | sort -u | tr "\n" " ")
  sed -i "s|^ffmpeg configuration: \$|ffmpeg configuration: $flags(from libavutil.so.58: ffmpeg doesn't run under emulation here)|" "$out"
fi
cat "$out"
grep -q '^VERDICT PASS' "$out" && ! grep -qE '^(claude|agy): /' "$out" && grep -qE '^ffmpeg: /usr/bin/ffmpeg ffmpeg .* owner=ffmpeg$' "$out" \
  && ! grep -q '^copyright file MISSING' "$out" && grep -q '^ffmpeg configuration: .*--enable-gpl' "$out" && ! grep -q -- '--enable-nonfree' "$out"
