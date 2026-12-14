import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import zlib from 'node:zlib';
import { bus, type UpaEvent } from '../server/bus.ts';
import {
  classifyDownloadError,
  downloads,
  DownloadTracker,
  type DownloadItem,
} from '../server/downloads.ts';
import { installGh, sha256 } from '../server/managedtools.ts';
import {
  chipSummary,
  formatEta,
  formatMb,
  formatProgressStats,
  formatSpeed,
} from '../web/downloads-model.js';

function makeTarGz(filePath: string, content: Buffer): Buffer {
  const hdr = Buffer.alloc(512, 0);
  hdr.write(filePath, 0, 'utf8');
  hdr.write('0000755\0', 100, 'ascii');
  hdr.write('0000000\0', 108, 'ascii');
  hdr.write('0000000\0', 116, 'ascii');
  hdr.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  hdr.write('00000000000\0', 136, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr.write('0', 156, 'ascii');
  hdr.write('ustar\0', 257, 'ascii');
  hdr.write('00', 263, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += hdr[i]!;
  hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  const pad = Buffer.alloc((512 - (content.length % 512)) % 512, 0);
  return zlib.gzipSync(Buffer.concat([hdr, content, pad, Buffer.alloc(1024, 0)]));
}

describe('NAT-PROG1 download progress model, error classification & server events', () => {
  test('classifyDownloadError detects offline, TLS proxy self-signed cert, disk full, timeout, checksum, and HTTP errors', () => {
    const off1 = classifyDownloadError(new Error('getaddrinfo EAI_AGAIN registry.npmjs.org'));
    assert.equal(off1.reason, 'offline');
    assert.match(off1.title, /offline/i);

    const off2 = classifyDownloadError('curl: (6) Could not resolve host: storage.googleapis.com');
    assert.equal(off2.reason, 'offline');

    const tls1 = classifyDownloadError(new Error('fetch failed: self-signed certificate in certificate chain'));
    assert.equal(tls1.reason, 'tls-proxy');
    assert.match(tls1.title, /self-signed certificate/i);
    assert.match(tls1.hint ?? '', /proxy|certificate/i);

    const tls2 = classifyDownloadError(Object.assign(new Error('TLS fail'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }));
    assert.equal(tls2.reason, 'tls-proxy');

    const tls3 = classifyDownloadError('curl: (60) SSL certificate problem: unable to get local issuer certificate');
    assert.equal(tls3.reason, 'tls-proxy');

    const disk1 = classifyDownloadError(Object.assign(new Error('write ENOSPC: no space left on device'), { code: 'ENOSPC' }));
    assert.equal(disk1.reason, 'disk-full');
    assert.match(disk1.title, /disk full/i);

    const to1 = classifyDownloadError('the download stalled (no data for 60 s)');
    assert.equal(to1.reason, 'timeout');

    const csum = classifyDownloadError("the download didn't match its pinned SHA-256");
    assert.equal(csum.reason, 'checksum');

    // "installed" / "not installed" contain "stalled": not a timeout (0.5.2 integration: agy's sha512 refusal).
    const csum2 = classifyDownloadError("Antigravity CLI 1.5.32: the download does not match the sha512 of Google's manifest: not installed");
    assert.equal(csum2.reason, 'checksum');
    assert.equal(classifyDownloadError('Claude Code 2.1.401 failed its check: installed but --version exits 139').reason, 'unknown');

    const http503 = classifyDownloadError('GitHub answered HTTP 503 for https://github.com/...');
    assert.equal(http503.reason, 'http');
  });

  test('DownloadTracker computes bytes, %, smoothed speed, ETA, throttles ticks, and publishes bus events', () => {
    let t = 1_000_000;
    const busEvents: UpaEvent[] = [];
    const onBus = (e: UpaEvent) => {
      if (e.type === 'downloads') busEvents.push(e);
    };
    bus.on('event', onBus);

    try {
      const tracker = new DownloadTracker({ now: () => t, throttleMs: 200, publishBus: true });
      const snapshots: DownloadItem[][] = [];
      const stop = tracker.onChange((items) => snapshots.push(items));

      const total = 290 * 1024 * 1024;
      tracker.start('engine:agy', {
        kind: 'engine',
        name: 'Antigravity CLI',
        bytesTotal: total,
        step: 'Downloading Antigravity CLI…',
        retryTarget: '/api/one/engine/agy/install',
      });
      assert.equal(snapshots.length, 1);
      assert.equal(snapshots[0]![0]!.state, 'downloading');
      assert.equal(snapshots[0]![0]!.pct, 0);

      // Tick within throttle window (100ms): updates state but does not emit yet
      t += 100;
      tracker.progress('engine:agy', 10 * 1024 * 1024, total);
      assert.equal(snapshots.length, 1);

      // Tick past throttle window (+1000ms): 29 MB downloaded -> 10%
      t += 1000;
      tracker.progress('engine:agy', 29 * 1024 * 1024, total);
      assert.equal(snapshots.length, 2);
      const mid = tracker.get('engine:agy')!;
      assert.equal(mid.pct, 10);
      assert.ok((mid.bytesPerSec ?? 0) > 10 * 1024 * 1024, `expected speed > 10 MB/s, got ${mid.bytesPerSec}`);
      assert.ok((mid.etaSec ?? 0) > 0 && (mid.etaSec ?? 0) < 60, `expected reasonable ETA, got ${mid.etaSec}`);

      // Step transition emits immediately
      t += 50;
      tracker.step('engine:agy', 'installing', 'Verifying SHA-512 and unpacking…');
      assert.equal(snapshots.length, 3);
      assert.equal(tracker.get('engine:agy')!.state, 'installing');

      // Done
      t += 500;
      tracker.done('engine:agy');
      assert.equal(snapshots.length, 4);
      const finished = tracker.get('engine:agy')!;
      assert.equal(finished.state, 'done');
      assert.equal(finished.pct, 100);
      assert.equal(finished.etaSec, 0);

      assert.equal(busEvents.length, 4);
      assert.equal(busEvents.at(-1)!.type, 'downloads');

      // Failure attaches classified error and preserves retryTarget
      tracker.start('tool:gh', {
        kind: 'tool',
        name: 'GitHub CLI',
        bytesTotal: 14 * 1024 * 1024,
        retryTarget: '/api/one/accounts/github/start',
      });
      t += 500;
      tracker.fail('tool:gh', new Error('self-signed certificate in certificate chain'));
      const failed = tracker.get('tool:gh')!;
      assert.equal(failed.state, 'failed');
      assert.equal(failed.error?.reason, 'tls-proxy');
      assert.equal(failed.retryTarget, '/api/one/accounts/github/start');

      // Dismiss removes item
      tracker.dismiss('tool:gh');
      assert.equal(tracker.get('tool:gh'), null);

      stop();
    } finally {
      bus.off('event', onBus);
    }
  });

  test('installGh streams download progress onto downloads tracker and classifies TLS proxy failure', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-gh-'));
    const binContent = Buffer.from('#!/bin/sh\necho gh\n' + 'x'.repeat(64 * 1024));
    const tgz = makeTarGz('gh_2.107.0_linux_arm64/bin/gh', binContent);
    const hash = sha256(tgz);
    const assetName = 'gh_2.107.0_linux_arm64.tar.gz';

    const seen: DownloadItem[] = [];
    const off = downloads.onChange((items) => {
      const gh = items.find((x) => x.id === 'tool:gh');
      if (gh) seen.push(gh);
    });

    const srv = http.createServer((req, res) => {
      if (req.url?.endsWith('checksums.txt')) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(`${hash}  ${assetName}\n`);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': String(tgz.length) });
      res.end(tgz);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as AddressInfo).port;
    const prevUrl = process.env.KRIYA_GH_RELEASE_URL;
    process.env.KRIYA_GH_RELEASE_URL = `http://127.0.0.1:${port}`;
    try {
      const dest = path.join(tmp, 'gh');
      await installGh({
        platform: 'linux',
        arch: 'arm64',
        pins: { [assetName]: hash },
        dest,
      });
      assert.ok(fs.existsSync(dest));
      assert.ok(seen.some((x) => x.state === 'downloading'));
      assert.ok(seen.some((x) => x.state === 'installing'));
      assert.equal(seen.at(-1)?.state, 'done');
      assert.equal(seen.at(-1)?.pct, 100);

      // TLS self-signed certificate failure is classified as tls-proxy
      await assert.rejects(
        () =>
          installGh({
            platform: 'linux',
            arch: 'arm64',
            pins: { [assetName]: hash },
            dest: path.join(tmp, 'gh-fail'),
            fetchImpl: (async () => {
              const err = Object.assign(new Error('fetch failed'), {
                cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }),
              });
              throw err;
            }) as unknown as typeof fetch,
          }),
        /self-signed certificate/i,
      );
      const failed = downloads.get('tool:gh');
      assert.equal(failed?.state, 'failed');
      assert.equal(failed?.error?.reason, 'tls-proxy');
    } finally {
      off();
      downloads.clear();
      srv.close();
      if (prevUrl === undefined) delete process.env.KRIYA_GH_RELEASE_URL;
      else process.env.KRIYA_GH_RELEASE_URL = prevUrl;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('web/downloads-model formats MB, speed, ETA, summary, and top-bar chip label cleanly', () => {
    assert.equal(formatMb(0), '0 MB');
    assert.equal(formatMb(512 * 1024), '0.5 MB');
    assert.equal(formatMb(145.6 * 1024 * 1024), '145.6 MB');
    assert.equal(formatSpeed(500 * 1024), '500 KB/s');
    assert.equal(formatSpeed(12.4 * 1024 * 1024), '12.4 MB/s');
    assert.equal(formatEta(0), 'almost done');
    assert.equal(formatEta(18), '18s left');
    assert.equal(formatEta(135), '2m 15s left');

    const active = {
      id: 'engine:agy',
      name: 'Antigravity CLI',
      state: 'downloading',
      bytesDone: 145 * 1024 * 1024,
      bytesTotal: 290 * 1024 * 1024,
      pct: 50,
      bytesPerSec: 10 * 1024 * 1024,
      etaSec: 15,
    };
    const stats = formatProgressStats(active);
    assert.equal(stats.mbText, '145.0 / 290.0 MB');
    assert.equal(stats.pctText, '50%');
    assert.equal(stats.speedText, '10.0 MB/s');
    assert.equal(stats.etaText, '15s left');
    assert.equal(stats.summary, '145.0 / 290.0 MB · 50% · 10.0 MB/s · 15s left');

    assert.deepEqual(chipSummary([]), null);
    assert.equal(chipSummary([active])?.label, 'Antigravity CLI · 50%');
    assert.equal(chipSummary([{ id: 'engine:agy', name: 'Antigravity CLI', state: 'failed' }])?.label, 'Antigravity CLI failed');
  });
});
