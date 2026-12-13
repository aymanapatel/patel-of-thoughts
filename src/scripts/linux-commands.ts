// Guest host-commands for the /me Alpine Linux OS. Each runs on the host page
// when the guest executes it, sharing profile data directly with the site and
// rendering clickable inline terminal buttons (`open`), animated `whoami`,
// first-use Bun downloads, and HD/ANSI terminal images (`img`).
import type {
  CommandsOption,
  HostCommand,
  HostCommandContext,
  KernelHandle,
} from 'unkernel/web';
import { profile } from '../data/profile';
import { whoamiLines } from '../data/whoami';
import {
  DEFAULT_BG,
  DEFAULT_RING,
  type RenderMode,
  type RgbaImage,
  decodeImageBytesOnHost,
  parseHexRgb,
  renderRgbaToIipOnHost,
  renderRgbaToLines,
} from './linux-image';
import { oscInlineButton } from './linux-xterm-buttons';

const ESC = '\x1b';
const RESET = `${ESC}[0m`;
const accent = (s: string) => `${ESC}[38;2;131;170;255m${s}${RESET}`;
const muted = (s: string) => `${ESC}[38;2;147;168;201m${s}${RESET}`;
const textColor = (s: string) => `${ESC}[38;2;227;236;255m${s}${RESET}`;
const bold = (s: string) => `${ESC}[1m${s}${ESC}[22m`;

const BTN_NORMAL = `${ESC}[48;2;23;50;92;38;2;227;236;255m`;
const BTN_ACCENT = `${ESC}[48;2;131;170;255;38;2;8;22;43;1m`;
const PROMPT_PREFIX = `${ESC}[34mayman@aymanpatel${ESC}[0m:${ESC}[94m~${ESC}[0m$ `;

export interface ProfileTarget {
  name: string;
  label: string;
  shortLabel: string;
  url: string;
  display: string;
  group: 'socials' | 'portfolio';
  accent?: boolean;
  trackEvent?: { name: string; props?: Record<string, string> };
}

function absolute(href: string): string {
  if (typeof window === 'undefined') return href;
  return new URL(href, window.location.origin).href;
}

function pretty(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
}

const handle = `@${new URL(profile.links.twitter).pathname.replace(/^\/|\/$/g, '')}`;

export function getSocialTargets(): ProfileTarget[] {
  return [
    {
      name: 'github',
      label: '◆ GITHUB',
      shortLabel: 'GITHUB',
      url: profile.links.github,
      display: pretty(profile.links.github),
      group: 'socials',
      trackEvent: {
        name: 'social_link_clicked',
        props: { platform: 'github' },
      },
    },
    {
      name: 'linkedin',
      label: 'in LINKEDIN',
      shortLabel: 'LINKEDIN',
      url: profile.links.linkedin,
      display: pretty(profile.links.linkedin),
      group: 'socials',
      trackEvent: {
        name: 'social_link_clicked',
        props: { platform: 'linkedin' },
      },
    },
    {
      name: 'x',
      label: `X ${handle}`,
      shortLabel: handle,
      url: profile.links.twitter,
      display: handle,
      group: 'socials',
      trackEvent: { name: 'social_link_clicked', props: { platform: 'x' } },
    },
  ];
}

export function getPortfolioTargets(): ProfileTarget[] {
  const blogUrl = absolute(profile.links.blog);
  const projectsUrl = absolute('/me#projects');
  const cvUrl = absolute(profile.links.cv);
  return [
    {
      name: 'blog',
      label: 'BLOG ->',
      shortLabel: 'BLOG',
      url: blogUrl,
      display: pretty(blogUrl),
      group: 'portfolio',
    },
    {
      name: 'projects',
      label: 'PROJECTS ->',
      shortLabel: 'PROJECTS',
      url: projectsUrl,
      display: pretty(projectsUrl),
      group: 'portfolio',
    },
    {
      name: 'cv',
      label: 'OPEN CV ->',
      shortLabel: 'CV ->',
      url: cvUrl,
      display: pretty(cvUrl),
      group: 'portfolio',
      accent: true,
      trackEvent: { name: 'cv_clicked' },
    },
  ];
}

export function getAllTargets(): ProfileTarget[] {
  return [...getSocialTargets(), ...getPortfolioTargets()];
}

/** JSON payload mounted at /opt/ayman/profile.json for guest scripts & Bun TUI. */
export function buildProfileJson(): string {
  const links = getAllTargets().map((t) => ({
    id: t.name,
    label: t.label,
    url: t.url,
    group: t.group,
    accent: Boolean(t.accent),
  }));
  return `${JSON.stringify({ name: profile.name, links, whoami: whoamiLines }, null, 2)}\n`;
}

/** Same-page anchors scroll; everything else opens in a new tab. */
export function openLink(url: string, id?: string): boolean {
  const target = new URL(url, window.location.href);
  if (id) {
    const item = getAllTargets().find((t) => t.name === id);
    if (item?.trackEvent) {
      (
        window as {
          posthog?: {
            capture(event: string, props?: Record<string, string>): void;
          };
        }
      ).posthog?.capture(item.trackEvent.name, item.trackEvent.props);
    }
  }
  if (
    target.origin === window.location.origin &&
    target.pathname === window.location.pathname &&
    target.hash
  ) {
    document.querySelector(target.hash)?.scrollIntoView({ behavior: 'smooth' });
    return true;
  }
  const opened = window.open(target.href, '_blank');
  if (opened) opened.opener = null;
  return opened !== null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function width(ctx: HostCommandContext): number {
  return Math.max(24, Math.min(ctx.cols || 84, 96));
}

function wrapLines(text: string, columns: number, indent: number): string[] {
  const max = Math.max(14, columns - indent);
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (line && line.length + 1 + word.length > max) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Formats a row of clickable terminal buttons using OSC 1338 markers so each
 * button is single-click clickable in xterm.js even after scrolling.
 */
function renderInlineButtons(
  ctx: HostCommandContext,
  items: ProfileTarget[],
): string {
  if (!ctx.isTTY.stdout) {
    return `${items.map((t) => `${t.name.padEnd(10)} ${t.url}`).join('\n')}\n`;
  }
  const maxCols = width(ctx);
  const lines: string[] = [];
  let current = ' ';
  let currentCols = 1;

  for (const item of items) {
    const text = `  ${item.label}  `;
    const btnWidth = [...text].length;
    const gap = currentCols > 1 ? 2 : 0;
    if (currentCols > 1 && currentCols + gap + btnWidth > maxCols) {
      lines.push(current);
      current = ' ';
      currentCols = 1;
    } else if (gap > 0) {
      current += '  ';
      currentCols += gap;
    }
    const style = item.accent ? BTN_ACCENT : BTN_NORMAL;
    current += `${oscInlineButton(item.name, item.url, btnWidth)}${style}${text}${RESET}`;
    currentCols += btnWidth;
  }
  if (currentCols > 1) lines.push(current);
  return `${lines.join('\n\n')}\n`;
}

/** Streams `whoami` with a live terminal typing animation when stdout is a TTY. */
async function streamWhoami(
  ctx: HostCommandContext,
  writer: WritableStreamDefaultWriter<Uint8Array | string>,
  opts: { instant?: boolean } = {},
): Promise<boolean> {
  const columns = width(ctx);
  const hang = columns >= 46;
  const animate = ctx.isTTY.stdout && !opts.instant;

  for (const item of whoamiLines) {
    if (ctx.signal.aborted) return false;
    const tag = `[${item.tag}] `;
    const indent = hang ? tag.length : 0;
    const wrapped = wrapLines(item.text, columns, indent);
    const isStatus = item.tag === 'status';
    const tagColored = isStatus ? accent(tag) : muted(tag);
    const bodyStart = isStatus
      ? `${ESC}[38;2;131;170;255m`
      : `${ESC}[38;2;227;236;255m`;

    if (!animate) {
      const joined = wrapped.join(`\n${' '.repeat(indent)}`);
      await writer.write(`${tagColored}${bodyStart}${joined}${RESET}\n`);
      continue;
    }

    await writer.write(tagColored);
    for (let li = 0; li < wrapped.length; li++) {
      const seg = wrapped[li];
      if (li > 0 && indent > 0) {
        await writer.write(' '.repeat(indent));
      }
      await writer.write(bodyStart);
      const chars = [...seg];
      const step = 3;
      for (let i = 0; i < chars.length; i += step) {
        if (ctx.signal.aborted) {
          await writer.write(`${RESET}\n`);
          return false;
        }
        await writer.write(chars.slice(i, i + step).join(''));
        if (!(await sleep(11, ctx.signal))) {
          await writer.write(`${RESET}\n`);
          return false;
        }
      }
      await writer.write(`${RESET}\n`);
    }
    if (!(await sleep(36, ctx.signal))) return false;
  }
  return true;
}

async function whoamiCommand(ctx: HostCommandContext): Promise<number> {
  const instant =
    ctx.args.includes('--instant') ||
    ctx.args.includes('--no-anim') ||
    ctx.args.includes('-i');
  const writer = ctx.stdout.getWriter();
  try {
    await streamWhoami(ctx, writer, { instant });
    return 0;
  } catch {
    return 0;
  } finally {
    writer.releaseLock();
  }
}

async function typeCommandLine(
  writer: WritableStreamDefaultWriter<Uint8Array | string>,
  cmd: string,
  signal: AbortSignal,
): Promise<boolean> {
  await writer.write(PROMPT_PREFIX);
  for (const ch of cmd) {
    if (signal.aborted) return false;
    await writer.write(textColor(ch));
    if (!(await sleep(24, signal))) return false;
  }
  await writer.write('\n');
  return sleep(65, signal);
}

/**
 * Boot intro sequence: runs inside the live Alpine shell right on startup (or
 * via `replay`), typing `open /socials`, `open /portfolio`, and animated `whoami`
 * before handing control to the live interactive `ash` prompt.
 */
async function bootIntroCommand(ctx: HostCommandContext): Promise<number> {
  const writer = ctx.stdout.getWriter();
  try {
    if (!(await typeCommandLine(writer, 'open /socials', ctx.signal))) return 0;
    await writer.write(renderInlineButtons(ctx, getSocialTargets()));
    await writer.write('\n');
    if (!(await sleep(110, ctx.signal))) return 0;

    if (!(await typeCommandLine(writer, 'open /portfolio', ctx.signal)))
      return 0;
    await writer.write(renderInlineButtons(ctx, getPortfolioTargets()));
    await writer.write('\n');
    if (!(await sleep(130, ctx.signal))) return 0;

    if (!(await typeCommandLine(writer, 'whoami', ctx.signal))) return 0;
    await streamWhoami(ctx, writer);
    await writer.write(
      `\n${muted('# real Alpine Linux 3.24 shell — click any button above or type ')}${accent('open')}${muted(', ')}${accent('whoami')}${muted(', ')}${accent('bun')}${muted(', ')}${accent('img')}${muted(', or ')}${accent('help')}\n`,
    );
    return 0;
  } catch {
    return 0;
  } finally {
    writer.releaseLock();
  }
}

function help(): string {
  const targets = getAllTargets();
  const rows: [string, string][] = [
    ['open', 'render clickable /socials & /portfolio buttons'],
    ['open /socials', 'render clickable GitHub, LinkedIn, X buttons'],
    ['open /portfolio', 'render clickable Blog, Projects, CV buttons'],
    ['open <name>', `open one of: ${targets.map((t) => t.name).join(', ')}`],
    ['whoami', 'typed profile summary (--instant to skip anim)'],
    ['bun [args]', 'download Bun aarch64 on first use & run JS/TS'],
    ['bun-cache', 'inspect or clear the IndexedDB Bun cache'],
    ['img [file]', 'render HD image in terminal (--bun|--pixel|--ascii)'],
    ['replay', 'replay the startup open + whoami sequence'],
    ['help', 'this list'],
    ['poweroff', 'shut the machine down'],
  ];
  const pad = Math.max(...rows.map(([name]) => name.length)) + 2;
  return [
    bold("ayman's alpine linux shell"),
    ...rows.map(
      ([name, what]) => `  ${accent(name.padEnd(pad))}${muted(what)}`,
    ),
    muted('  …plus Alpine Linux tools: ls, cat, uname, top, vi, /opt/ayman'),
    '',
  ].join('\n');
}

function openCommand(
  ctx: HostCommandContext,
  name = ctx.args[0] ?? '',
): string | { exitCode: number } {
  const arg = name.replace(/^\.?\/+/, '').toLowerCase();
  // Bare `open` renders both groups of clickable link buttons!
  if (!arg || arg === 'all' || arg === 'links') {
    return `${muted('/socials')}\n${renderInlineButtons(ctx, getSocialTargets())}\n${muted('/portfolio')}\n${renderInlineButtons(ctx, getPortfolioTargets())}`;
  }
  if (arg === 'socials') return renderInlineButtons(ctx, getSocialTargets());
  if (arg === 'portfolio')
    return renderInlineButtons(ctx, getPortfolioTargets());

  const targets = getAllTargets();
  const target = targets.find((t) => t.name === arg);
  if (!target) {
    const writer = ctx.stderr.getWriter();
    writer.write(
      `open: no such page: ${arg}\ntry: open, open /socials, open /portfolio, or open ${targets.map((t) => t.name).join('|')}\n`,
    );
    writer.releaseLock();
    return { exitCode: 1 };
  }
  const opened = openLink(target.url, target.name);
  const pill = renderInlineButtons(ctx, [target]).trimEnd();
  return opened
    ? `${muted('opening')} ${target.display}\n${pill}\n`
    : `${muted('popup blocked — click to open:')}\n${pill}\n`;
}

function createHostImageCommand(opts: {
  getVm: () => KernelHandle | undefined;
  getAvatarImage: () => Promise<RgbaImage>;
}): HostCommand {
  return async (ctx) => {
    let file = '/opt/ayman/avatar.png';
    let targetW = Math.min(28, Math.max(12, (ctx.cols || 60) - 4));
    let targetH: number | undefined;
    let circle = false;
    let bg = DEFAULT_BG;
    let ring: typeof DEFAULT_RING | null = DEFAULT_RING;
    let mode: RenderMode = 'iip';
    let slotId: string | undefined;
    let noReserve = false;

    const args = ctx.args;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-h' || a === '--help') {
        return [
          'usage: img [file] [--width N] [--height N] [--circle] [--mode iip|half|ascii|sixel] [--hd|--pixel|--ascii|--sixel] [--bun]',
          '  defaults to /opt/ayman/avatar.png in HD (OSC 1337) mode',
          '  --bun  force running the native Bun TypeScript renderer (/opt/ayman/img-render.ts)',
          '',
        ].join('\n');
      }
      if (a === '-w' || a === '--width') {
        targetW = Number.parseInt(args[++i] ?? '24', 10) || 24;
      } else if (a === '--height') {
        targetH = Number.parseInt(args[++i] ?? '0', 10) || undefined;
      } else if (a === '-c' || a === '--circle') {
        circle = true;
      } else if (a === '--bg') {
        bg = parseHexRgb(args[++i] ?? '', DEFAULT_BG);
      } else if (a === '--ring') {
        const val = args[++i] ?? '';
        ring = val === 'none' ? null : parseHexRgb(val, DEFAULT_RING);
      } else if (a === '--mode' || a === '-m') {
        const val = args[++i];
        if (
          val === 'iip' ||
          val === 'half' ||
          val === 'ascii' ||
          val === 'sixel'
        ) {
          mode = val;
        }
      } else if (a === '--hd' || a === '--iip') {
        mode = 'iip';
      } else if (a === '--pixel' || a === '--half') {
        mode = 'half';
      } else if (a === '--ascii') {
        mode = 'ascii';
      } else if (a === '--sixel') {
        mode = 'sixel';
      } else if (a === '--id') {
        slotId = args[++i];
      } else if (a === '--no-reserve') {
        noReserve = true;
      } else if (!a.startsWith('-')) {
        file = a;
      }
    }

    try {
      let rgba: RgbaImage;
      if (file === '/opt/ayman/avatar.png' || file === 'avatar.png') {
        rgba = await opts.getAvatarImage();
      } else {
        const vm = opts.getVm();
        if (!vm) throw new Error('kernel not running');
        const resolved = file.startsWith('/') ? file : `${ctx.cwd}/${file}`;
        const read = await vm.exec('cat', [resolved], {
          encoding: 'buffer',
          signal: ctx.signal,
        });
        if (read.exitCode !== 0 || read.stdout.byteLength === 0) {
          throw new Error(`cannot read ${file}`);
        }
        rgba = await decodeImageBytesOnHost(read.stdout);
      }

      if (mode === 'iip') {
        const { seq, heightRows } = await renderRgbaToIipOnHost(rgba, {
          width: targetW,
          height: targetH,
          circle,
          ring,
          id: slotId,
        });
        return noReserve ? seq : `${seq}${'\n'.repeat(heightRows)}`;
      }

      const lines = renderRgbaToLines(rgba, {
        width: targetW,
        height: targetH,
        circle,
        bg,
        ring,
        mode,
      });
      return `${lines.join('\n')}\n`;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const writer = ctx.stderr.getWriter();
      await writer.write(`img: ${msg}\n`);
      writer.releaseLock();
      return { exitCode: 1 };
    }
  };
}

export function createOsCommands(opts: {
  getVm: () => KernelHandle | undefined;
  getAvatarImage: () => Promise<RgbaImage>;
  ensureBun: HostCommand;
  bunCache: HostCommand;
  tui: HostCommand;
}): CommandsOption {
  return {
    help,
    whoami: whoamiCommand,
    socials: (ctx) => renderInlineButtons(ctx, getSocialTargets()),
    portfolio: (ctx) => renderInlineButtons(ctx, getPortfolioTargets()),
    open: (ctx) => openCommand(ctx),
    cv: (ctx) => openCommand(ctx, 'cv'),
    'kw-boot-intro': bootIntroCommand,
    'kw-open-url': (ctx) => {
      const url = ctx.args[0];
      if (!url) return { exitCode: 1 };
      openLink(url);
      return 0;
    },
    'kw-ensure-bun': opts.ensureBun,
    'bun-cache': opts.bunCache,
    'kw-img-host': createHostImageCommand({
      getVm: opts.getVm,
      getAvatarImage: opts.getAvatarImage,
    }),
    'kw-tui': opts.tui,
  };
}

export const welcome = `${muted('# Alpine Linux 3.24 (aarch64) on Linux 7.x WebAssembly kernel')}\r\n`;
