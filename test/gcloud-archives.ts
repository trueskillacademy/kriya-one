import zlib from 'node:zlib';

// Small archives with Google's layout (one top folder), and broken or hostile ones, for the gcloud tests.

export type Entry = { name: string; data?: string; type?: string; link?: string; mode?: number };

export function tarGz(files: Entry[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    const data = Buffer.from(f.data ?? '');
    const h = Buffer.alloc(512);
    h.write(f.name, 0, 100);
    h.write(`${(f.mode ?? 0o755).toString(8).padStart(7, '0')}\0`, 100);
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write(f.type ?? '0', 156);
    h.write(f.link ?? '', 157, 100);
    h.write('ustar\x0000', 257);
    h.write('        ', 148);
    h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
    parts.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}

export function zip(files: Entry[]): Buffer {
  const body: Buffer[] = [];
  const list: Buffer[] = [];
  let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const data = Buffer.from(f.data ?? '');
    const packed = zlib.deflateRawSync(data);
    const common = Buffer.alloc(26); // version … extra length, the same in both headers
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(zlib.crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    common.copy(c, 6);
    c.writeUInt32LE(((f.mode ?? 0o100644) << 16) >>> 0, 38);
    c.writeUInt32LE(off, 42);
    const sig = Buffer.from([0x50, 0x4b, 3, 4]);
    body.push(sig, common, name, packed);
    list.push(c, name);
    off += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...body, cd, end]);
}

/**
 * A stand-in for gcloud's own Python (the program Kriya starts on Linux).
 * It answers version, the sign-in's two steps, and prints what it was given for every other command.
 */
export const fakePython = (version: string) => `#!/bin/sh
shift
case "$*" in
  version) echo "Google Cloud SDK ${version}" ;;
  "auth login --no-launch-browser")
    echo "Go to the following link in your browser, and complete the sign-in prompts:"
    echo
    echo "    https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=x&state=abc&prompt=consent"
    echo
    printf "Once finished, enter the verification code provided in your browser: "
    read -r code
    if [ "$code" != "4/0GoodCode" ]; then echo "ERROR: (gcloud.auth.login) (invalid_grant) Bad Request for $code" >&2; exit 1; fi
    mkdir -p "$CLOUDSDK_CONFIG"; echo "plain-refresh-secret" > "$CLOUDSDK_CONFIG/credentials.db" ;;
  "config get-value account") echo "maker@example.test" ;;
  "auth print-refresh-token maker@example.test") cat "$CLOUDSDK_CONFIG/credentials.db" ;;
  "projects list"*) echo '[{"projectId":"demo-shop-1","name":"Demo shop"},{"projectId":"demo-blog-22","name":"Demo blog"}]' ;;
  *)
    echo "args: $*"
    echo "project: $CLOUDSDK_CORE_PROJECT"
    echo "token: $(cat "$CLOUDSDK_AUTH_ACCESS_TOKEN_FILE")"
    echo "files: $(ls | tr '\\n' ' ')"
    echo "config: $CLOUDSDK_CONFIG"
    case "$*" in *"delete broken"*) echo "ERROR: (gcloud) no such thing" >&2; exit 3 ;; *wait*) sleep 1 ;; esac
    if [ -n "$PEEK" ]; then cat "$PEEK"; fi ;;
esac
`;
export const sdk = (version: string, more: Entry[] = []): Entry[] => [
  { name: 'google-cloud-sdk/', type: '5' },
  { name: 'google-cloud-sdk/lib/gcloud.py', data: '# gcloud\n', mode: 0o644 },
  { name: 'google-cloud-sdk/platform/bundledpythonunix/bin/python3.14', data: fakePython(version) },
  { name: 'google-cloud-sdk/platform/bundledpythonunix/bin/python3', type: '2', link: 'python3.14' },
  { name: 'google-cloud-sdk/bin/gcloud', data: `#!/bin/sh\necho "real gcloud ${version} config=$CLOUDSDK_CONFIG usage=$CLOUDSDK_CORE_DISABLE_USAGE_REPORTING args=$*"\n` },
  ...more,
];
