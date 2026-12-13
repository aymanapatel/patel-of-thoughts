// Boots a real Alpine Linux 3.24 OS on unkernel (Linux 7.x compiled to WebAssembly)
// inside a tmux-style split-pane terminal on /me:
//  - Top-left pane  (0:avatar): pinned HD circular avatar rendered via OSC 1337 / Bun
//  - Bottom-left    (2:links):  compact clickable terminal quick links & commands
//  - Right pane     (1:ash*):   live interactive Alpine Linux shell; on boot runs
//                               `open /socials`, `open /portfolio`, and animated `whoami`,
//                               and re-renders clickable inline buttons whenever `open` is typed.
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import {
  BaseDisk,
  type BootProgress,
  type KernelHandle,
  MemoryFs,
  checkSupport,
  createKernel,
  fetchRoutes,
  gunzipIfNeeded,
} from 'unkernel/web';
import { createBunRuntime, getCachedBunMeta } from './linux-bun';
import {
  buildProfileJson,
  createOsCommands,
  getPortfolioTargets,
  getSocialTargets,
  openLink,
} from './linux-commands';
import {
  BUN_IMAGE_RENDERER_SOURCE,
  DEFAULT_BG,
  DEFAULT_RING,
  type RgbaImage,
  decodeImageBytesOnHost,
  fetchImageBytes,
  renderRgbaToIipOnHost,
  renderRgbaToLines,
} from './linux-image';
import { BUN_TUI_SOURCE, createDashboardTui } from './linux-tui';
import { attachXtermInlineButtons } from './linux-xterm-buttons';
import {
  type XtermImageController,
  attachXtermImageRenderer,
} from './linux-xterm-images';

const MIB = 1024 * 1024;
const ALPINE_DISTRO_URL = '/distros/alpine.erofs';
const AVATAR_URL = '/images/ayman-patel.png';
const AVATAR_SLOT_ID = 'ayman-pane-avatar';

// Cache the fetched Alpine 3.24 EROFS image in memory across poweroff/reboot cycles.
// Fetching as a single response and serving via BaseDisk avoids HTTP 206 Range +
// Content-Encoding: gzip mismatches on static dev/preview servers and CDNs, and makes
// every block read synchronous zero-copy.
let alpineImageCache: Promise<Uint8Array> | null = null;

async function loadAlpineDistroDisk(
  onStatus: (msg: string) => void,
  signal: AbortSignal,
): Promise<BaseDisk> {
  if (!alpineImageCache) {
    alpineImageCache = (async () => {
      onStatus('downloading Alpine Linux 3.24…');
      const res = await fetch(ALPINE_DISTRO_URL, { signal });
      if (!res.ok) {
        throw new Error(
          `failed to download ${ALPINE_DISTRO_URL} (HTTP ${res.status})`,
        );
      }
      const total = Number(res.headers.get('content-length') || 0);
      let raw: Uint8Array;
      if (res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let loaded = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          loaded += value.byteLength;
          const mb = (loaded / MIB).toFixed(1);
          const totalPart =
            total >= loaded ? ` / ${(total / MIB).toFixed(1)}` : '';
          onStatus(`downloading Alpine Linux 3.24 ${mb}${totalPart} MB…`);
        }
        raw = new Uint8Array(loaded);
        let offset = 0;
        for (const chunk of chunks) {
          raw.set(chunk, offset);
          offset += chunk.byteLength;
        }
      } else {
        raw = new Uint8Array(await res.arrayBuffer());
      }
      const bytes = await gunzipIfNeeded(raw);
      if (bytes.byteLength < 65536) {
        throw new Error(`Alpine image truncated (${bytes.byteLength} bytes)`);
      }
      return bytes;
    })().catch((err) => {
      alpineImageCache = null;
      throw err;
    });
  }

  const bytes = await alpineImageCache;
  return new BaseDisk({
    size: bytes.byteLength,
    identity: `alpine-3.24.4-erofs:${bytes.byteLength}`,
    read(off: number, len: number) {
      return bytes.subarray(off, off + len);
    },
  });
}

// Printed by the setup line below; split in the command so the tty's echo
// never matches it. Runs `kw-boot-intro` (types open + animated whoami) and
// lands straight at the live interactive Alpine ash prompt.
const READY = 'KW_READY';
const SETUP = `alias help=/run/kw/bin/help; alias replay='clear; /run/kw/bin/kw-boot-intro'; export PS1='\\[\\033[34m\\]ayman@\\h\\[\\033[0m\\]:\\[\\033[94m\\]\\w\\[\\033[0m\\]\\$ '; cd ~; printf 'KW_''READY\\n'; /run/kw/bin/kw-boot-intro\n`;

const GUEST_BUN_SHIM = `#!/bin/sh
[ -x /opt/bun-rt/bin/bun ] || /run/kw/bin/kw-ensure-bun || exit 127
export LD_LIBRARY_PATH="/opt/bun-rt/lib\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"
exec /opt/bun-rt/bin/bun "$@"
`;

const GUEST_BUNX_SHIM = `#!/bin/sh
[ -x /opt/bun-rt/bin/bun ] || /run/kw/bin/kw-ensure-bun || exit 127
export LD_LIBRARY_PATH="/opt/bun-rt/lib\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"
exec /opt/bun-rt/bin/bun x "$@"
`;

const GUEST_IMG_WRAPPER = `#!/bin/sh
force_bun=0
file=""
first=1
for a in "$@"; do
  if [ "$first" -eq 1 ]; then set --; first=0; fi
  if [ "$a" = "--bun" ]; then
    force_bun=1
  else
    set -- "$@" "$a"
    case "$a" in -*) ;; *) file="$a" ;; esac
  fi
done
if [ "$force_bun" -eq 1 ]; then
  exec /usr/local/bin/bun /opt/ayman/img-render.ts "$@"
fi
if [ -x /opt/bun-rt/bin/bun ]; then
  case "\${file:-/opt/ayman/avatar.png}" in
    *.png|*.PNG|*.bmp|*.BMP|*.ppm|*.PPM)
      exec /usr/local/bin/bun /opt/ayman/img-render.ts "$@" ;;
  esac
fi
exec /run/kw/bin/kw-img-host "$@"
`;

const GUEST_ME_WRAPPER = `#!/bin/sh
if [ "$1" = "--bun" ]; then
  shift
  exec /usr/local/bin/bun /opt/ayman/tui.ts "$@"
fi
if [ "$1" = "--tui" ]; then
  shift
  old=$(stty -g 2>/dev/null)
  stty raw -echo 2>/dev/null
  /run/kw/bin/kw-tui "$@"
  rc=$?
  [ -n "$old" ] && stty "$old" 2>/dev/null
  exit $rc
fi
clear
exec /run/kw/bin/kw-boot-intro
`;

const GUEST_README = `# Ayman's Embedded Alpine Linux OS (unkernel)

Commands:
  open            Render clickable /socials & /portfolio buttons inline
  open /socials   Render clickable GitHub, LinkedIn, X buttons
  open /portfolio Render clickable Blog, Projects, CV buttons
  open <name>     Open github, linkedin, x, blog, projects, or cv
  whoami          Typed profile summary (--instant skips animation)
  bun [args]      Download Bun (aarch64 musl) on first use from npmjs.org & run
  bunx <pkg>      Run packages with Bun
  bun-cache       Inspect or clear the IndexedDB Bun cache (\`bun-cache clear\`)
  img [file]      Render HD/pixel/ascii/sixel images (--bun forces Bun renderer)
  replay          Clear terminal and replay startup open + whoami intro
  me --tui        Open alternate-screen TUI (\`me --bun\` for pure-Bun TUI)
`;

type AvatarMode = 'iip' | 'half' | 'ascii';

function cssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value || fallback;
}

function describe(progress: BootProgress): string {
  switch (progress.stage) {
    case 'download': {
      const loaded = (progress.loaded / MIB).toFixed(1);
      if (progress.done) return `downloaded ${progress.what} (${loaded} MB)`;
      const total = progress.total
        ? ` / ${(progress.total / MIB).toFixed(1)}`
        : '';
      return `downloading ${progress.what} ${loaded}${total} MB`;
    }
    case 'compile':
      return 'compiling Linux kernel…';
    case 'compiled':
      return `compiled in ${Math.round(progress.ms)} ms`;
    case 'memory':
      return 'allocating memory…';
    case 'instantiate':
      return 'instantiating kernel…';
    case 'start':
      return 'booting Alpine Linux 3.24…';
    default:
      return 'booting…';
  }
}

export interface LinuxShellHandle {
  refit(): void;
}

export function mountLinuxShell(
  pane: HTMLElement,
  onClosed: (cleanupDom: () => void) => void,
): LinuxShellHandle | undefined {
  const screen = pane.querySelector<HTMLElement>('[data-linux-screen]');
  const status = pane.querySelector<HTMLElement>('[data-linux-status]');
  const stopButton = pane.querySelector<HTMLButtonElement>('[data-linux-stop]');
  const toggleButton = pane.querySelector<HTMLButtonElement>(
    '[data-linux-toggle]',
  );
  if (!screen || !status || !stopButton) return;

  const setStatus = (
    message: string,
    tone: 'info' | 'ok' | 'error' = 'info',
  ) => {
    status.textContent = message;
    status.dataset.tone = tone;
  };

  let vm: KernelHandle | undefined;
  let shellTerm: Terminal | undefined;
  let avatarTerm: Terminal | undefined;
  let shellImages: XtermImageController | undefined;
  let avatarImages: XtermImageController | undefined;
  let shellButtons: { dispose(): void } | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let doRefit: (() => void) | undefined;
  let closed = false;
  let stopping = false;
  const abort = new AbortController();

  let onReplayClick: (() => void) | undefined;

  const close = () => {
    if (closed) return;
    closed = true;
    abort.abort();
    resizeObserver?.disconnect();
    stopButton.removeEventListener('click', onStop);
    if (toggleButton && onReplayClick) {
      toggleButton.removeEventListener('click', onReplayClick);
    }

    let cleaned = false;
    const cleanupDom = () => {
      if (cleaned) return;
      cleaned = true;
      shellButtons?.dispose();
      shellImages?.dispose();
      avatarImages?.dispose();
      shellTerm?.dispose();
      avatarTerm?.dispose();
      screen.replaceChildren();
      stopButton.disabled = false;
      stopButton.textContent = 'poweroff';
      if (toggleButton) toggleButton.hidden = true;
      status.textContent = '';
      delete status.dataset.tone;
    };

    onClosed(cleanupDom);
  };

  const onStop = () => {
    if (stopping || closed) return;
    stopping = true;
    stopButton.disabled = true;
    stopButton.textContent = 'powering off…';
    if (vm) vm.stop({ reason: 'poweroff' }).finally(close);
    else close();
  };

  stopButton.disabled = false;
  stopButton.textContent = 'poweroff';
  stopButton.addEventListener('click', onStop);
  if (toggleButton) toggleButton.hidden = true;
  screen.replaceChildren();

  const boot = async () => {
    setStatus('checking browser support…');
    const support = await checkSupport();
    if (closed) return;
    if (!support.ok) {
      stopButton.textContent = 'close';
      setStatus(
        `This browser can't run the kernel yet (${support.problems.join('; ')}). Try Chrome or Edge 137+, or Firefox 153+.`,
        'error',
      );
      return;
    }

    await document.fonts?.ready;
    if (closed) return;

    const accent = cssVar('--color-terminal-accent', '#83aaff');
    const background = cssVar('--color-terminal-bg', '#0d1e38');
    const foreground = cssVar('--color-terminal-text', '#e3ecff');
    const muted = cssVar('--color-terminal-muted', '#93a8c9');
    const hover = cssVar('--color-terminal-hover', '#b3ceff');

    const termTheme = {
      background,
      foreground,
      cursor: accent,
      cursorAccent: background,
      selectionBackground: 'rgba(131, 170, 255, 0.3)',
      black: '#08162b',
      brightBlack: muted,
      blue: accent,
      brightBlue: hover,
      cyan: '#7fd6ff',
      brightCyan: '#b5e8ff',
      white: foreground,
      brightWhite: '#ffffff',
    };

    // ── Build tmux-style split-pane terminal DOM inside `.linux-shell-screen` ──
    const tmux = document.createElement('div');
    tmux.className = 'tmux-layout';

    const leftCol = document.createElement('aside');
    leftCol.className = 'tmux-left';

    // Top-left pane: pinned avatar terminal (`0:avatar`)
    const avatarPane = document.createElement('section');
    avatarPane.className = 'tmux-pane tmux-avatar-pane';
    avatarPane.innerHTML = `
      <div class="tmux-pane-bar">
        <span class="tmux-pane-id">0:avatar</span>
        <span class="tmux-pane-meta" data-avatar-meta>hd</span>
      </div>
      <div class="tmux-avatar-term" data-avatar-term></div>
      <p class="tmux-avatar-caption"><span class="tmux-dot" aria-hidden="true"></span>Available to connect</p>
      <div class="tmux-avatar-controls">
        <button type="button" class="tmux-btn tmux-btn-accent" data-avatar-bun>▸ bun render</button>
        <button type="button" class="tmux-btn" data-avatar-mode>mode: hd</button>
      </div>
    `;

    // Bottom-left pane: compact quick-open buttons (`2:links`)
    const linksPane = document.createElement('section');
    linksPane.className = 'tmux-pane tmux-links-pane';
    const linksBar = document.createElement('div');
    linksBar.className = 'tmux-pane-bar';
    linksBar.innerHTML = `<span class="tmux-pane-id">2:open</span><span class="tmux-pane-meta">click or type</span>`;
    linksPane.appendChild(linksBar);

    const linksBody = document.createElement('div');
    linksBody.className = 'tmux-links-body';

    const appendLinkGroup = (
      cmd: string,
      items: ReturnType<typeof getSocialTargets>,
    ) => {
      const cmdBtn = document.createElement('button');
      cmdBtn.type = 'button';
      cmdBtn.className = 'tmux-cmd-trigger';
      cmdBtn.innerHTML = `<span class="tmux-prompt">&gt;</span> ${cmd}`;
      cmdBtn.title = `Run "${cmd}" in the terminal`;
      cmdBtn.addEventListener('click', () => {
        if (!vm) return;
        vm.write(`${cmd}\n`);
        shellTerm?.focus();
      });
      linksBody.appendChild(cmdBtn);

      const grid = document.createElement('div');
      grid.className = 'tmux-link-grid';
      for (const item of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = item.accent
          ? 'tmux-btn tmux-btn-primary tmux-btn-span'
          : item.name === 'x'
            ? 'tmux-btn tmux-btn-span'
            : 'tmux-btn';
        btn.textContent = item.label;
        btn.addEventListener('click', () => {
          openLink(item.url, item.name);
          setStatus(`opened ${item.display}`, 'ok');
        });
        grid.appendChild(btn);
      }
      linksBody.appendChild(grid);
    };

    appendLinkGroup('open /socials', getSocialTargets());
    appendLinkGroup('open /portfolio', getPortfolioTargets());
    linksPane.appendChild(linksBody);

    leftCol.append(avatarPane, linksPane);

    // Right pane: live Alpine Linux interactive shell (`1:ash*`)
    const rightPane = document.createElement('section');
    rightPane.className = 'tmux-pane tmux-shell-pane';
    rightPane.innerHTML = `
      <div class="tmux-pane-bar tmux-pane-bar-active">
        <span class="tmux-pane-id">1:ash*</span>
        <span class="tmux-pane-meta">ayman@aymanpatel:~</span>
      </div>
      <div class="tmux-shell-term" data-shell-term></div>
    `;

    // Bottom tmux status bar
    const tmuxBar = document.createElement('div');
    tmuxBar.className = 'tmux-statusbar';
    tmuxBar.innerHTML = `
      <div class="tmux-status-left">
        <span class="tmux-session">[ayman]</span>
        <span class="tmux-win">0:avatar</span>
        <span class="tmux-win is-active">1:ash*</span>
        <span class="tmux-win">2:open</span>
      </div>
      <span class="tmux-status-right" data-tmux-right>alpine 3.24 · aarch64 · bun: on-demand</span>
    `;

    const panesWrap = document.createElement('div');
    panesWrap.className = 'tmux-panes';
    panesWrap.append(leftCol, rightPane);
    tmux.append(panesWrap, tmuxBar);
    screen.appendChild(tmux);

    const avatarTermEl =
      avatarPane.querySelector<HTMLElement>('[data-avatar-term]')!;
    const shellTermEl =
      rightPane.querySelector<HTMLElement>('[data-shell-term]')!;
    const avatarMetaEl =
      avatarPane.querySelector<HTMLElement>('[data-avatar-meta]')!;
    const avatarBunBtn =
      avatarPane.querySelector<HTMLButtonElement>('[data-avatar-bun]')!;
    const avatarModeBtn =
      avatarPane.querySelector<HTMLButtonElement>('[data-avatar-mode]')!;
    const tmuxRightEl =
      tmuxBar.querySelector<HTMLElement>('[data-tmux-right]')!;

    // Mount dedicated mini xterm for the pinned top-left avatar pane.
    avatarTerm = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.15,
      disableStdin: true,
      cursorBlink: false,
      cursorInactiveStyle: 'none',
      scrollback: 0,
      theme: termTheme,
    });
    const avatarFit = new FitAddon();
    avatarTerm.loadAddon(avatarFit);
    avatarTerm.open(avatarTermEl);
    avatarFit.fit();
    avatarTerm.write('\x1b[?25l');
    avatarImages = attachXtermImageRenderer(avatarTerm);

    // Mount main interactive Alpine Linux shell xterm in the right pane.
    shellTerm = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
      fontSize: 13,
      lineHeight: 1.32,
      cursorBlink: true,
      cursorStyle: 'block',
      scrollback: 2500,
      linkHandler: {
        activate: (_event, uri) => {
          openLink(uri);
        },
      },
      theme: termTheme,
    });
    const shellFit = new FitAddon();
    shellTerm.loadAddon(shellFit);
    shellTerm.open(shellTermEl);
    shellFit.fit();
    shellImages = attachXtermImageRenderer(shellTerm);
    shellButtons = attachXtermInlineButtons(shellTerm, (url, id) => {
      openLink(url, id);
      const prettyUrl = url
        .replace(/^https?:\/\/(www\.)?/, '')
        .replace(/\/$/, '');
      setStatus(`opened ${prettyUrl}`, 'ok');
    });

    setStatus('loading profile assets…');
    const [avatarBytes, cachedBun] = await Promise.all([
      fetchImageBytes(AVATAR_URL).catch(() => new Uint8Array(0)),
      getCachedBunMeta(),
    ]);
    if (closed) return;

    let avatarDecodedPromise: Promise<RgbaImage> | null = null;
    const getAvatarImage = () => {
      if (!avatarDecodedPromise) {
        avatarDecodedPromise = decodeImageBytesOnHost(avatarBytes, AVATAR_URL);
      }
      return avatarDecodedPromise;
    };

    // State for the pinned top-left avatar renderer.
    let avatarMode: AvatarMode = 'iip';
    let bunAvatarIipSeq: string | null = null;
    let bunAvatarHalfLines: string[] | null = null;
    let bunAvatarAsciiLines: string[] | null = null;
    let bunAvatarMeta: { version: string; ms: number } | null = null;
    let busyBunRender = false;

    const paintPinnedAvatar = async () => {
      if (closed || !avatarTerm) return;
      avatarFit.fit();
      const cols = Math.max(12, avatarTerm.cols);
      const rows = Math.max(6, avatarTerm.rows);
      const targetH = Math.max(6, Math.min(rows, Math.floor(cols / 2.05)));
      const targetW = Math.min(cols, Math.round(targetH * 2.05));
      const padLeft = Math.max(0, Math.floor((cols - targetW) / 2));
      const padTop = Math.max(0, Math.floor((rows - targetH) / 2));

      avatarModeBtn.textContent =
        avatarMode === 'iip'
          ? 'mode: hd'
          : avatarMode === 'half'
            ? 'mode: px'
            : 'mode: ascii';

      if (avatarMode === 'iip') {
        let seq = bunAvatarIipSeq;
        if (!seq) {
          const rgba = await getAvatarImage().catch(() => null);
          if (!rgba || closed) return;
          const rendered = await renderRgbaToIipOnHost(rgba, {
            width: targetW,
            height: targetH,
            circle: true,
            ring: DEFAULT_RING,
            id: AVATAR_SLOT_ID,
          });
          seq = rendered.seq;
          avatarMetaEl.textContent = 'host · hd';
        } else if (bunAvatarMeta) {
          avatarMetaEl.textContent = `bun ${bunAvatarMeta.version} · hd`;
        }
        avatarTerm.write(`\x1b[2J\x1b[${padTop + 1};${padLeft + 1}H${seq}`);
        avatarImages?.relayout();
        return;
      }

      // Clear any OSC 1337 overlay before painting ANSI half-blocks / ASCII.
      avatarTerm.write(`\x1b]1337;Clear=${AVATAR_SLOT_ID}\x07\x1b[2J`);
      let lines: string[] | null =
        avatarMode === 'half' ? bunAvatarHalfLines : bunAvatarAsciiLines;
      if (!lines) {
        const rgba = await getAvatarImage().catch(() => null);
        if (!rgba || closed) return;
        lines = renderRgbaToLines(rgba, {
          width: targetW,
          height: targetH,
          circle: true,
          bg: DEFAULT_BG,
          ring: DEFAULT_RING,
          mode: avatarMode,
        });
        avatarMetaEl.textContent = `host · ${avatarMode}`;
      } else if (bunAvatarMeta) {
        avatarMetaEl.textContent = `bun ${bunAvatarMeta.version} · ${avatarMode}`;
      }

      const margin = ' '.repeat(padLeft);
      const positioned = lines
        .slice(0, rows - padTop)
        .map((line, i) => `\x1b[${padTop + i + 1};1H${margin}${line}`)
        .join('');
      avatarTerm.write(positioned);
    };

    // Paint the crisp HD circular avatar immediately while Alpine boots!
    doRefit = () => {
      if (closed) return;
      shellFit.fit();
      shellImages?.relayout();
      if (vm && shellTerm) vm.resize(shellTerm.cols, shellTerm.rows);
      bunAvatarHalfLines = null;
      bunAvatarAsciiLines = null;
      void paintPinnedAvatar();
    };
    void paintPinnedAvatar();

    // Host filesystem mounted at /opt/ayman inside Alpine Linux over 9p.
    const appFs = new MemoryFs();
    appFs.mkdirp('/bin', { mode: 0o755 });
    if (avatarBytes.byteLength > 0) {
      appFs.writeFile('/avatar.png', avatarBytes, { mode: 0o644 });
    }
    appFs.writeFile('/profile.json', buildProfileJson(), { mode: 0o644 });
    appFs.writeFile('/img-render.ts', BUN_IMAGE_RENDERER_SOURCE, {
      mode: 0o755,
    });
    appFs.writeFile('/tui.ts', BUN_TUI_SOURCE, { mode: 0o755 });
    appFs.writeFile('/README.md', GUEST_README, { mode: 0o644 });
    appFs.writeFile('/bin/bun', GUEST_BUN_SHIM, { mode: 0o755 });
    appFs.writeFile('/bin/bunx', GUEST_BUNX_SHIM, { mode: 0o755 });
    appFs.writeFile('/bin/img', GUEST_IMG_WRAPPER, { mode: 0o755 });
    appFs.writeFile('/bin/me', GUEST_ME_WRAPPER, { mode: 0o755 });

    const updateTmuxRight = (bunText: string) => {
      tmuxRightEl.textContent = `alpine 3.24 · aarch64 · ${bunText}`;
    };
    if (cachedBun) updateTmuxRight(`bun ${cachedBun.version} cached`);

    const bunRuntime = createBunRuntime(() => vm, {
      onStatus: (msg) => {
        setStatus(msg, 'info');
        updateTmuxRight(msg.replace(/^bun:\s*/, 'bun '));
      },
      onStateChange: (info) => {
        if (info) {
          setStatus(`alpine 3.24 · aarch64 · bun ${info.version} ready`, 'ok');
          updateTmuxRight(`bun ${info.version} ready`);
          avatarBunBtn.textContent = '▸ bun render';
        }
      },
    });

    const dashboard = createDashboardTui({
      getVm: () => vm,
      bunRuntime,
      getAvatarImage,
      openUrl: openLink,
      onStatus: (msg) => setStatus(msg, 'ok'),
    });

    const commands = createOsCommands({
      getVm: () => vm,
      getAvatarImage,
      ensureBun: bunRuntime.createEnsureCommand(),
      bunCache: bunRuntime.createCacheCommand(),
      tui: dashboard.command,
    });

    // Wire top-left avatar pane buttons (`▸ bun render` & `mode: hd|px|ascii`).
    avatarModeBtn.addEventListener('click', () => {
      avatarMode =
        avatarMode === 'iip' ? 'half' : avatarMode === 'half' ? 'ascii' : 'iip';
      void paintPinnedAvatar();
    });

    avatarBunBtn.addEventListener('click', async () => {
      if (busyBunRender || !vm || closed) return;
      busyBunRender = true;
      avatarBunBtn.disabled = true;
      avatarBunBtn.textContent = 'loading bun…';
      avatarMetaEl.textContent = 'downloading…';
      try {
        const info = await bunRuntime.ensureMounted({
          signal: abort.signal,
          onProgress: (msg) => {
            setStatus(msg, 'info');
            updateTmuxRight(msg.replace(/^bun:\s*/, 'bun '));
          },
        });
        if (closed || !avatarTerm) return;

        avatarBunBtn.textContent = 'rendering…';
        avatarMetaEl.textContent = `bun ${info.version}…`;
        const cols = Math.max(12, avatarTerm.cols);
        const rows = Math.max(6, avatarTerm.rows);
        const targetH = Math.max(6, Math.min(rows, Math.floor(cols / 2.05)));
        const targetW = Math.min(cols, Math.round(targetH * 2.05));

        const cliArgs = [
          '/opt/ayman/img-render.ts',
          '/opt/ayman/avatar.png',
          '--circle',
          '--mode',
          avatarMode,
          '--width',
          String(targetW),
          '--height',
          String(targetH),
        ];
        if (avatarMode === 'iip') {
          cliArgs.push('--id', AVATAR_SLOT_ID, '--no-reserve');
        }

        const t0 = performance.now();
        const res = await vm.exec('/usr/local/bin/bun', cliArgs, {
          signal: abort.signal,
        });
        const elapsed = Math.round(performance.now() - t0);
        if (res.exitCode !== 0) {
          throw new Error(res.stderr.trim() || `exit ${res.exitCode}`);
        }

        bunAvatarMeta = { version: info.version, ms: elapsed };
        if (avatarMode === 'iip') {
          bunAvatarIipSeq = res.stdout.trim();
        } else if (avatarMode === 'half') {
          bunAvatarHalfLines = res.stdout.replace(/\r?\n$/, '').split(/\r?\n/);
        } else {
          bunAvatarAsciiLines = res.stdout.replace(/\r?\n$/, '').split(/\r?\n/);
        }
        await paintPinnedAvatar();
        setStatus(
          `alpine 3.24 · bun ${info.version} · rendered ${avatarMode === 'iip' ? 'HD PNG' : avatarMode} in ${elapsed} ms`,
          'ok',
        );
        updateTmuxRight(`bun ${info.version} · ${elapsed}ms`);
      } catch (err) {
        console.error('[ayman-os] bun avatar render failed:', err);
        const msg = err instanceof Error ? err.message : String(err);
        setStatus(`bun render failed: ${msg}`, 'error');
        avatarMetaEl.textContent = 'error';
      } finally {
        busyBunRender = false;
        avatarBunBtn.disabled = false;
        avatarBunBtn.textContent = '▸ bun render';
      }
    });

    const alpineDisk = await loadAlpineDistroDisk(
      (msg) => setStatus(msg),
      abort.signal,
    );
    if (closed) return;

    const baseKernelOptions = {
      distro: alpineDisk,
      memoryMiB: 512,
      memoryFallbackMiB: [384, 256],
      consoleSize: { cols: shellTerm.cols, rows: shellTerm.rows },
      onProgress: (progress: BootProgress) => setStatus(describe(progress)),
      log: (message: string) => console.debug(message),
      net: fetchRoutes(undefined, {
        'registry.npmjs.org': 'https://registry.npmjs.org',
      }),
      mounts: { '/opt/ayman': appFs },
      commands,
      signal: abort.signal,
    };

    let persistentDisk = false;
    if (typeof indexedDB !== 'undefined') {
      try {
        vm = await createKernel({
          ...baseKernelOptions,
          disks: [{ kind: 'data', template: 'bundled', name: 'ayman-me-data' }],
        });
        persistentDisk = true;
      } catch (diskErr) {
        if (closed) return;
        console.warn(
          'Persistent IndexedDB disk unavailable, falling back to memory:',
          diskErr,
        );
        setStatus('booting Alpine Linux 3.24 (memory mode)…');
        vm = await createKernel(baseKernelOptions);
      }
    } else {
      vm = await createKernel(baseKernelOptions);
    }

    if (closed) {
      vm.stop();
      return;
    }

    const running = vm;
    const terminal = shellTerm;

    // Hide kernel boot logs and setup command until READY arrives.
    const decoder = new TextDecoder();
    let buffered = '';
    let live = false;
    const goLive = (rest: string) => {
      if (live) return;
      live = true;
      terminal.write(rest);
    };

    running.onOutput((bytes) => {
      if (live) {
        terminal.write(bytes);
        return;
      }
      buffered += decoder.decode(bytes, { stream: true });
      const at = buffered.indexOf(READY);
      if (at !== -1) {
        goLive(buffered.slice(at + READY.length).replace(/^\r?\n/, ''));
      }
    });

    terminal.onData((data) => {
      running.write(data);
    });

    setStatus('linking OS commands & Bun shim…');
    await running
      .exec(
        'sh',
        [
          '-c',
          'mkdir -p /usr/local/bin && ln -sf /opt/ayman/bin/bun /usr/local/bin/bun && ln -sf /opt/ayman/bin/bunx /usr/local/bin/bunx && ln -sf /opt/ayman/bin/img /usr/local/bin/img && ln -sf /opt/ayman/bin/me /usr/local/bin/me && hostname aymanpatel',
        ],
        { user: 'root' },
      )
      .catch(() => {});
    if (closed) return;

    running.write(SETUP);
    setTimeout(() => goLive(buffered), 5000);

    resizeObserver = new ResizeObserver(() => {
      doRefit?.();
    });
    resizeObserver.observe(screen);

    if (toggleButton) {
      toggleButton.hidden = false;
      toggleButton.textContent = 'replay';
      toggleButton.title = 'Replay open + typed whoami intro';
      onReplayClick = () => {
        running.write('\x03clear && /run/kw/bin/kw-boot-intro\n');
        terminal.focus();
      };
      toggleButton.addEventListener('click', onReplayClick);
    }

    const bunHint = cachedBun
      ? `bun ${cachedBun.version} cached`
      : 'bun on first use';
    const diskHint = persistentDisk ? 'persistent' : 'memory';
    setStatus(`running · alpine 3.24 · ${diskHint} · ${bunHint}`, 'ok');
    terminal.focus();

    running.exited.then(close, close);
  };

  boot().catch((error: unknown) => {
    if (closed) return;
    console.error(error);
    stopButton.textContent = 'close';
    setStatus(
      `Boot failed: ${error instanceof Error ? error.message : String(error)}`,
      'error',
    );
  });

  return {
    refit: () => doRefit?.(),
  };
}
