#!/usr/bin/env node
// Re-syncs the Alpine Linux rootfs matching the installed `unkernel` version
// and extracts Alpine's aarch64 libstdc++ / libgcc runtime libraries required
// by `@oven/bun-linux-aarch64-musl` into `public/`.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fetchDistro } from 'unkernel/node';

const ROOT = path.resolve(import.meta.dirname, '..');
const ALPINE_REPO = 'https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/';

const alpinePath = await fetchDistro('alpine', {
  onProgress: (e) => {
    if (e.stage === 'done') console.log(`Alpine ready: ${e.path}`);
  },
});

const distrosDir = path.join(ROOT, 'public/distros');
mkdirSync(distrosDir, { recursive: true });
copyFileSync(alpinePath, path.join(distrosDir, 'alpine.erofs'));
console.log('Copied public/distros/alpine.erofs');

const work = mkdtempSync(path.join(tmpdir(), 'unkernel-alpine-libs-'));
try {
  const idxRes = await fetch(`${ALPINE_REPO}APKINDEX.tar.gz`);
  if (!idxRes.ok) throw new Error(`APKINDEX fetch failed: ${idxRes.status}`);
  const idxPath = path.join(work, 'APKINDEX.tar.gz');
  writeFileSync(idxPath, Buffer.from(await idxRes.arrayBuffer()));

  const indexText = execFileSync('tar', ['-xzOf', idxPath, 'APKINDEX'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });

  const findPkg = (name) => {
    for (const block of indexText.split('\n\n')) {
      const lines = block.split('\n');
      if (lines.find((l) => l.startsWith('P:'))?.slice(2) === name) {
        const ver = lines.find((l) => l.startsWith('V:'))?.slice(2);
        return `${name}-${ver}.apk`;
      }
    }
    throw new Error(`Package ${name} not found in Alpine APKINDEX`);
  };

  for (const pkg of ['libstdc++', 'libgcc']) {
    const file = findPkg(pkg);
    console.log(`Downloading ${file}...`);
    const res = await fetch(`${ALPINE_REPO}${file}`);
    if (!res.ok) throw new Error(`Failed to fetch ${file}: ${res.status}`);
    const apkPath = path.join(work, file);
    writeFileSync(apkPath, Buffer.from(await res.arrayBuffer()));
    execFileSync('tar', ['-xzf', apkPath, '-C', work], { stdio: 'pipe' });
  }

  const outLibDir = path.join(ROOT, 'public/os/lib');
  mkdirSync(outLibDir, { recursive: true });
  for (const so of ['libstdc++.so.6', 'libgcc_s.so.1']) {
    const src = path.join(work, 'usr/lib', so);
    const dst = path.join(outLibDir, `${so}.gz.bin`);
    const gz = execFileSync('gzip', ['-9', '-c', src]);
    writeFileSync(dst, gz);
    console.log(
      `Wrote public/os/lib/${so}.gz.bin (${(gz.byteLength / 1024).toFixed(0)} KiB)`,
    );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
