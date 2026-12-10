// Boots a real Linux kernel (unkernel: Linux compiled to WebAssembly) inside
// the /me terminal. Loaded with a dynamic import on click, so neither the
// SDK nor the 13 MB kernel image is fetched on page load.
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { type BootProgress, checkSupport, createKernel, type KernelHandle } from 'unkernel/web';
import { openLink, profileCommands, welcome } from './linux-commands';

const MIB = 1024 * 1024;

// Printed by the setup line below; split in the command so the tty's echo
// of that line never contains it. The alias is needed because `help` is an
// ash builtin, which would otherwise win over the host command.
const READY = 'KW_READY';
const SETUP = `hostname aymanpatel; alias help=/run/kw/bin/help; export PS1='\\[\\033[34m\\]root@\\h\\[\\033[0m\\]:\\[\\033[94m\\]\\w\\[\\033[0m\\]# '; cd ~; printf 'KW_''READY\\n'\n`;

function cssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function describe(progress: BootProgress): string {
  switch (progress.stage) {
    case 'download': {
      const loaded = (progress.loaded / MIB).toFixed(1);
      if (progress.done) return `downloaded ${progress.what} (${loaded} MB)`;
      const total = progress.total ? ` / ${(progress.total / MIB).toFixed(1)}` : '';
      return `downloading ${progress.what} ${loaded}${total} MB`;
    }
    case 'compile':
      return 'compiling kernel…';
    case 'compiled':
      return `compiled in ${Math.round(progress.ms)} ms`;
    case 'memory':
      return 'allocating memory…';
    case 'instantiate':
      return 'instantiating…';
    case 'start':
      return 'starting kernel…';
    default:
      return 'booting…';
  }
}

export function mountLinuxShell(pane: HTMLElement, onClosed: () => void) {
  const screen = pane.querySelector<HTMLElement>('[data-linux-screen]');
  const status = pane.querySelector<HTMLElement>('[data-linux-status]');
  const stopButton = pane.querySelector<HTMLButtonElement>('[data-linux-stop]');
  if (!screen || !status || !stopButton) return;

  const setStatus = (message: string, tone: 'info' | 'ok' | 'error' = 'info') => {
    status.textContent = message;
    status.dataset.tone = tone;
  };

  let vm: KernelHandle | undefined;
  let term: Terminal | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let closed = false;
  const abort = new AbortController();

  const close = () => {
    if (closed) return;
    closed = true;
    abort.abort();
    resizeObserver?.disconnect();
    term?.dispose();
    screen.replaceChildren();
    stopButton.removeEventListener('click', onStop);
    onClosed();
  };

  const onStop = () => {
    if (vm) vm.stop({ reason: 'poweroff' }).finally(close);
    else close();
  };

  stopButton.textContent = 'poweroff';
  stopButton.addEventListener('click', onStop);
  screen.replaceChildren();
  pane.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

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

    term = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 2000,
      linkHandler: {
        activate: (_event, uri) => {
          openLink(uri);
        },
      },
      theme: {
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
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(screen);
    fit.fit();

    vm = await createKernel({
      memoryMiB: 256,
      memoryFallbackMiB: [128],
      consoleSize: { cols: term.cols, rows: term.rows },
      onProgress: (progress) => setStatus(describe(progress)),
      log: (message) => console.debug(message),
      commands: profileCommands,
      signal: abort.signal,
    });
    if (closed) {
      vm.stop();
      return;
    }

    const running = vm;
    const terminal = term;
    // Hide the kernel log and the prompt setup: show output only from the
    // READY marker on, or after a short failsafe if it never arrives.
    const decoder = new TextDecoder();
    let buffered = '';
    let live = false;
    const goLive = (rest: string) => {
      if (live) return;
      live = true;
      terminal.write(welcome);
      terminal.write(rest);
    };
    running.onOutput((bytes) => {
      if (live) {
        terminal.write(bytes);
        return;
      }
      buffered += decoder.decode(bytes, { stream: true });
      const at = buffered.indexOf(READY);
      if (at !== -1) goLive(buffered.slice(at + READY.length).replace(/^\r?\n/, ''));
    });
    terminal.onData((data) => running.write(data));

    setStatus('linking commands…');
    await running.exec('true').catch(() => {});
    if (closed) return;
    running.write(SETUP);
    setTimeout(() => goLive(buffered), 4000);

    resizeObserver = new ResizeObserver(() => {
      fit.fit();
      running.resize(terminal.cols, terminal.rows);
    });
    resizeObserver.observe(screen);

    setStatus('running · busybox · offline', 'ok');
    terminal.focus();

    running.exited.then(close, close);
  };

  boot().catch((error: unknown) => {
    if (closed) return;
    console.error(error);
    stopButton.textContent = 'close';
    setStatus(`Boot failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
  });
}
