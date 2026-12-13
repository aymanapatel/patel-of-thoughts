// First-use Bun.js downloader and runtime mounter for the /me Alpine Linux OS.
// Fetches @oven/bun-linux-aarch64-musl directly from registry.npmjs.org (CORS),
// decompresses it natively in the browser via DecompressionStream('gzip'),
// persists the ELF binary in IndexedDB, and mounts it + Alpine's C++ libs at
// /opt/bun-rt over 9p on first invocation of `bun` or `bunx`.
import {
  type HostCommand,
  type KernelHandle,
  MemoryFs,
  gunzipIfNeeded,
} from 'unkernel/web';

export const BUN_MOUNT_PATH = '/opt/bun-rt';
export const BUN_BIN_PATH = `${BUN_MOUNT_PATH}/bin/bun`;
export const BUN_LIB_PATH = `${BUN_MOUNT_PATH}/lib`;

const BUN_REGISTRIES = [
  'https://registry.npmjs.org/@oven/bun-linux-aarch64-musl',
  'https://registry.npmmirror.com/@oven/bun-linux-aarch64-musl',
];
const LIB_STDCXX_URL = '/os/lib/libstdc++.so.6.gz.bin';
const LIB_GCC_URL = '/os/lib/libgcc_s.so.1.gz.bin';
const TAR_ENTRY_PATH = 'package/bin/bun';

const IDB_NAME = 'ayman-os-bun-v1';
const IDB_STORE = 'runtime';
const MIB = 1024 * 1024;

export interface BunMeta {
  version: string;
  size: number;
  cachedAt: number;
}

export interface BunReadyInfo {
  version: string;
  size: number;
  fromCache: boolean;
}

export interface BunRuntimeController {
  isMounted(): boolean;
  getVersion(): string | null;
  ensureMounted(opts?: {
    version?: string;
    onProgress?: (message: string) => void;
    signal?: AbortSignal;
  }): Promise<BunReadyInfo>;
  createEnsureCommand(): HostCommand;
  createCacheCommand(): HostCommand;
}

// ── IndexedDB persistence (single record for the ELF binary + tiny meta) ──

function openBunDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getCachedBunMeta(): Promise<BunMeta | null> {
  const db = await openBunDb();
  if (!db) return null;
  try {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const meta = (await idbReq(tx.objectStore(IDB_STORE).get('meta'))) as
      | BunMeta
      | undefined;
    return meta && typeof meta.version === 'string' && meta.size > 0
      ? meta
      : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

async function readCachedBunBinary(): Promise<{
  meta: BunMeta;
  binary: Uint8Array;
} | null> {
  const db = await openBunDb();
  if (!db) return null;
  try {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const [meta, raw] = await Promise.all([
      idbReq(store.get('meta')) as Promise<BunMeta | undefined>,
      idbReq(store.get('bun')) as Promise<Uint8Array | ArrayBuffer | undefined>,
    ]);
    if (!meta || !raw) return null;
    const binary = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (!isElfBinary(binary)) return null;
    return { meta, binary };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

async function writeCachedBunBinary(
  meta: BunMeta,
  binary: Uint8Array,
): Promise<boolean> {
  const db = await openBunDb();
  if (!db) return false;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(meta, 'meta');
      store.put(binary, 'bun');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB aborted'));
    });
    return true;
  } catch {
    // QuotaExceededError or private browsing: keep running in memory.
    return false;
  } finally {
    db.close();
  }
}

export async function clearBunCache(): Promise<void> {
  const db = await openBunDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } finally {
    db.close();
  }
}

// ── Streaming gzip + POSIX tar extractor (zero dependencies) ──────────────

export function isElfBinary(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 64 &&
    bytes[0] === 0x7f &&
    bytes[1] === 0x45 &&
    bytes[2] === 0x4c &&
    bytes[3] === 0x46
  );
}

function readTarString(buf: Uint8Array, start: number, len: number): string {
  let end = start;
  const limit = start + len;
  while (end < limit && buf[end] !== 0) end++;
  return new TextDecoder().decode(buf.subarray(start, end));
}

function readTarSize(buf: Uint8Array, start: number, len: number): number {
  if ((buf[start] & 0x80) !== 0) {
    // GNU base-256 big-endian binary size.
    let val = 0;
    for (let i = 1; i < len; i++) val = val * 256 + buf[start + i];
    return val;
  }
  const text = readTarString(buf, start, len).trim();
  return text ? Number.parseInt(text, 8) : 0;
}

function parsePaxRecords(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const text = new TextDecoder().decode(data);
  let pos = 0;
  while (pos < text.length) {
    const sp = text.indexOf(' ', pos);
    if (sp === -1) break;
    const recLen = Number.parseInt(text.slice(pos, sp), 10);
    if (!Number.isFinite(recLen) || recLen <= 0) break;
    const record = text.slice(sp + 1, pos + recLen);
    const eq = record.indexOf('=');
    if (eq !== -1) {
      out[record.slice(0, eq)] = record.slice(eq + 1).replace(/\n$/, '');
    }
    pos += recLen;
  }
  return out;
}

function normalizeTarPath(name: string): string {
  return name.replace(/^\.\//, '').replace(/^\/+/, '');
}

/**
 * Streams a `.tgz` response body through native `DecompressionStream('gzip')`
 * and extracts a single file entry without buffering the entire archive.
 */
export async function extractTarEntryFromGzip(
  body: ReadableStream<Uint8Array>,
  targetPath: string,
  opts: {
    totalBytes?: number;
    onProgress?: (downloadedBytes: number, totalBytes: number) => void;
  } = {},
): Promise<Uint8Array> {
  const want = normalizeTarPath(targetPath);
  const totalBytes = opts.totalBytes ?? 0;
  let downloaded = 0;
  let lastReported = 0;

  const progressStream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      downloaded += chunk.byteLength;
      if (
        opts.onProgress &&
        (downloaded - lastReported >= 512 * 1024 ||
          (totalBytes > 0 && downloaded >= totalBytes))
      ) {
        lastReported = downloaded;
        opts.onProgress(downloaded, totalBytes);
      }
      controller.enqueue(chunk);
    },
  });

  const decompressed = body
    .pipeThrough(progressStream)
    .pipeThrough(
      new DecompressionStream('gzip') as unknown as ReadableWritablePair<
        Uint8Array,
        Uint8Array
      >,
    );
  const reader = decompressed.getReader();

  // Rolling chunk queue so we never repeatedly allocate giant buffers.
  const queue: Uint8Array[] = [];
  let queueOffset = 0;
  let buffered = 0;
  let eof = false;

  const ensure = async (need: number): Promise<boolean> => {
    while (buffered < need && !eof) {
      const { value, done } = await reader.read();
      if (done) {
        eof = true;
        break;
      }
      if (value && value.byteLength > 0) {
        queue.push(value);
        buffered += value.byteLength;
      }
    }
    return buffered >= need;
  };

  const readExact = async (dest: Uint8Array): Promise<void> => {
    let written = 0;
    while (written < dest.byteLength) {
      if (!(await ensure(1))) {
        throw new Error('Unexpected end of tar archive');
      }
      const head = queue[0];
      const avail = head.byteLength - queueOffset;
      const take = Math.min(avail, dest.byteLength - written);
      dest.set(head.subarray(queueOffset, queueOffset + take), written);
      written += take;
      buffered -= take;
      queueOffset += take;
      if (queueOffset >= head.byteLength) {
        queue.shift();
        queueOffset = 0;
      }
    }
  };

  const skipExact = async (count: number): Promise<void> => {
    let left = count;
    while (left > 0) {
      if (!(await ensure(1))) return;
      const head = queue[0];
      const avail = head.byteLength - queueOffset;
      const take = Math.min(avail, left);
      left -= take;
      buffered -= take;
      queueOffset += take;
      if (queueOffset >= head.byteLength) {
        queue.shift();
        queueOffset = 0;
      }
    }
  };

  const header = new Uint8Array(512);
  let nextPax: Record<string, string> | null = null;
  let nextLongName: string | null = null;

  try {
    while (await ensure(512)) {
      await readExact(header);
      // Two zero blocks signal end-of-archive.
      let allZero = true;
      for (let i = 0; i < 512; i++) {
        if (header[i] !== 0) {
          allZero = false;
          break;
        }
      }
      if (allZero) break;

      const rawName = readTarString(header, 0, 100);
      const prefix = readTarString(header, 345, 155);
      const typeFlag = header[156];
      let size = readTarSize(header, 124, 12);
      const pad = (512 - (size % 512)) % 512;

      if (typeFlag === 0x78 /* 'x' PAX */) {
        const paxBuf = new Uint8Array(size);
        await readExact(paxBuf);
        await skipExact(pad);
        nextPax = parsePaxRecords(paxBuf);
        continue;
      }
      if (typeFlag === 0x67 /* 'g' global PAX */) {
        await skipExact(size + pad);
        continue;
      }
      if (typeFlag === 0x4c /* 'L' GNU LongName */) {
        const nameBuf = new Uint8Array(size);
        await readExact(nameBuf);
        await skipExact(pad);
        nextLongName = readTarString(nameBuf, 0, nameBuf.length);
        continue;
      }

      let fullName =
        nextPax?.path ??
        nextLongName ??
        (prefix ? `${prefix}/${rawName}` : rawName);
      if (nextPax?.size) size = Number.parseInt(nextPax.size, 10);
      nextPax = null;
      nextLongName = null;

      fullName = normalizeTarPath(fullName);
      const isRegular = typeFlag === 0 || typeFlag === 0x30; /* '0' */

      if (isRegular && fullName === want) {
        const out = new Uint8Array(size);
        await readExact(out);
        if (opts.onProgress && totalBytes > 0) {
          opts.onProgress(totalBytes, totalBytes);
        }
        return out;
      }

      await skipExact(size + pad);
    }
    throw new Error(`Entry '${targetPath}' not found in tarball`);
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function fetchGunzipAsset(
  url: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`fetch ${url} failed: ${msg}`);
  }
  if (!res.ok) throw new Error(`fetch ${url} returned HTTP ${res.status}`);
  const raw = new Uint8Array(await res.arrayBuffer());
  const bytes = await gunzipIfNeeded(raw);
  if (!isElfBinary(bytes)) {
    throw new Error(`${url} did not decode to an ELF shared library`);
  }
  return bytes;
}

async function downloadBunFromRegistries(
  tag: string,
  opts: {
    signal?: AbortSignal;
    report: (msg: string) => void;
  },
): Promise<{ version: string; binary: Uint8Array }> {
  const errors: string[] = [];
  for (const base of BUN_REGISTRIES) {
    const host = new URL(base).host;
    const metaUrl = `${base}/${encodeURIComponent(tag)}`;
    try {
      opts.report(
        `bun: resolving @oven/bun-linux-aarch64-musl@${tag} (${host})…`,
      );
      const metaRes = await fetch(metaUrl, { signal: opts.signal });
      if (!metaRes.ok) {
        errors.push(`${host} metadata HTTP ${metaRes.status}`);
        continue;
      }
      const meta = (await metaRes.json()) as {
        version?: string;
        dist?: { tarball?: string };
      };
      if (!meta.version || !meta.dist?.tarball) {
        errors.push(`${host} missing tarball metadata`);
        continue;
      }

      const resolvedVersion = meta.version;
      opts.report(`bun: downloading ${resolvedVersion} from ${host}…`);
      const tgzRes = await fetch(meta.dist.tarball, { signal: opts.signal });
      if (!tgzRes.ok || !tgzRes.body) {
        errors.push(`${host} tarball HTTP ${tgzRes.status}`);
        continue;
      }
      const totalBytes = Number(tgzRes.headers.get('content-length') ?? 0);
      const binary = await extractTarEntryFromGzip(
        tgzRes.body,
        TAR_ENTRY_PATH,
        {
          totalBytes,
          onProgress: (loaded, total) => {
            const mb = (loaded / MIB).toFixed(1);
            if (total > 0) {
              const totMb = (total / MIB).toFixed(1);
              const pct = Math.min(100, Math.round((loaded / total) * 100));
              opts.report(
                `bun: downloading ${resolvedVersion} · ${mb} / ${totMb} MB (${pct}%)`,
              );
            } else {
              opts.report(`bun: downloading ${resolvedVersion} · ${mb} MB`);
            }
          },
        },
      );
      if (!isElfBinary(binary)) {
        errors.push(`${host} extracted file is not ELF`);
        continue;
      }
      return { version: resolvedVersion, binary };
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      errors.push(
        `${host}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  throw new Error(`download failed (${errors.join('; ')})`);
}

// ── Runtime controller for a booted kernel ────────────────────────────────

export function createBunRuntime(
  getVm: () => KernelHandle | undefined,
  opts: {
    onStateChange?: (info: BunReadyInfo | null) => void;
    onStatus?: (message: string) => void;
  } = {},
): BunRuntimeController {
  let mountedVersion: string | null = null;
  let mountedSize = 0;
  let inflight: Promise<BunReadyInfo> | null = null;
  let cachedLibs: { libstd: Uint8Array; libgcc: Uint8Array } | null = null;

  const loadRuntimeLibs = async (signal?: AbortSignal) => {
    if (cachedLibs) return cachedLibs;
    const [libstd, libgcc] = await Promise.all([
      fetchGunzipAsset(LIB_STDCXX_URL, signal),
      fetchGunzipAsset(LIB_GCC_URL, signal),
    ]);
    cachedLibs = { libstd, libgcc };
    return cachedLibs;
  };

  const ensureMounted: BunRuntimeController['ensureMounted'] = async ({
    version,
    onProgress,
    signal,
  } = {}) => {
    const requested = version?.replace(/^bun-/, '').replace(/^v/, '').trim();
    const wantSpecific = requested && requested !== 'latest' ? requested : null;

    if (mountedVersion && (!wantSpecific || wantSpecific === mountedVersion)) {
      return { version: mountedVersion, size: mountedSize, fromCache: true };
    }

    if (inflight) return inflight;

    const report = (msg: string) => {
      onProgress?.(msg);
      opts.onStatus?.(msg);
    };

    inflight = (async () => {
      const vm = getVm();
      if (!vm) throw new Error('Linux kernel is not running');

      // Load Alpine C++ runtime libs first (same-origin, ~950 KB total).
      report('bun: loading Alpine C++ runtime libraries…');
      const { libstd, libgcc } = await loadRuntimeLibs(signal);
      let bunBinary: Uint8Array | null = null;
      let resolvedVersion = '';
      let fromCache = false;

      // 1. Try IndexedDB cache first.
      const cached = await readCachedBunBinary();
      if (cached && (!wantSpecific || cached.meta.version === wantSpecific)) {
        report(`bun: loading ${cached.meta.version} from browser cache…`);
        bunBinary = cached.binary;
        resolvedVersion = cached.meta.version;
        fromCache = true;
      }

      // 2. Otherwise download directly from npm registry (CORS-enabled, with mirror fallback).
      if (!bunBinary) {
        const tag = wantSpecific ?? 'latest';
        const downloaded = await downloadBunFromRegistries(tag, {
          signal,
          report,
        });
        resolvedVersion = downloaded.version;
        bunBinary = downloaded.binary;

        report(
          `bun: caching ${resolvedVersion} (${(bunBinary.byteLength / MIB).toFixed(1)} MB) in IndexedDB…`,
        );
        await writeCachedBunBinary(
          {
            version: resolvedVersion,
            size: bunBinary.byteLength,
            cachedAt: Date.now(),
          },
          bunBinary,
        );
      }

      const runtimeFs = new MemoryFs();
      runtimeFs.mkdirp('/lib', { mode: 0o755 });
      runtimeFs.mkdirp('/bin', { mode: 0o755 });
      runtimeFs.writeFile('/lib/libstdc++.so.6', libstd, { mode: 0o755 });
      runtimeFs.writeFile('/lib/libgcc_s.so.1', libgcc, { mode: 0o755 });
      runtimeFs.writeFile('/bin/bun', bunBinary, { mode: 0o755 });

      report(`bun: mounting ${BUN_MOUNT_PATH}…`);
      const existing = vm.mounts.get(BUN_MOUNT_PATH);
      if (existing) await existing.unmount().catch(() => {});
      await vm.mount(BUN_MOUNT_PATH, runtimeFs, { readOnly: true });

      mountedVersion = resolvedVersion;
      mountedSize = bunBinary.byteLength;
      const ready: BunReadyInfo = {
        version: resolvedVersion,
        size: mountedSize,
        fromCache,
      };
      opts.onStateChange?.(ready);
      report(
        `bun ${resolvedVersion} ready (${fromCache ? 'cached' : 'downloaded & cached'})`,
      );
      return ready;
    })();

    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  };

  const createEnsureCommand = (): HostCommand => async (ctx) => {
    const writer = ctx.stderr.getWriter();
    const isTty = ctx.isTTY.stderr;
    const writeLine = async (msg: string) => {
      try {
        if (isTty) {
          await writer.write(`\r\x1b[2K\x1b[90m${msg}\x1b[0m`);
        } else {
          await writer.write(`${msg}\n`);
        }
      } catch {
        // Guest exited or pipe closed.
      }
    };

    try {
      const info = await ensureMounted({
        version: ctx.env.KW_BUN_VERSION,
        signal: ctx.signal,
        onProgress: (msg) => {
          void writeLine(msg);
        },
      });
      if (isTty) {
        await writer.write(
          `\r\x1b[2K\x1b[90mbun: ${info.version} ready (${info.fromCache ? 'IndexedDB cache' : 'saved to IndexedDB'})\x1b[0m\n`,
        );
      }
      return 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await writer.write(`\nbun: install failed: ${msg}\n`);
      return 127;
    } finally {
      writer.releaseLock();
    }
  };

  const createCacheCommand = (): HostCommand => async (ctx) => {
    const sub = (ctx.args[0] ?? 'status').toLowerCase();
    if (sub === 'clear' || sub === 'reset') {
      await clearBunCache();
      const vm = getVm();
      const existing = vm?.mounts.get(BUN_MOUNT_PATH);
      if (existing) await existing.unmount().catch(() => {});
      mountedVersion = null;
      mountedSize = 0;
      opts.onStateChange?.(null);
      return 'cleared Bun cache in IndexedDB; next `bun` call will download fresh\n';
    }
    const meta = await getCachedBunMeta();
    if (!meta) {
      return `bun cache: empty (will download @oven/bun-linux-aarch64-musl on first use)\n`;
    }
    const mb = (meta.size / MIB).toFixed(1);
    const state = mountedVersion
      ? `mounted at ${BUN_MOUNT_PATH}`
      : 'not yet mounted';
    return `bun cache: v${meta.version} (${mb} MB in IndexedDB, ${state})\n`;
  };

  return {
    isMounted: () => mountedVersion !== null,
    getVersion: () => mountedVersion,
    ensureMounted,
    createEnsureCommand,
    createCacheCommand,
  };
}
