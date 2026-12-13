// Interactive split-pane TUI rendered inside the /me Alpine Linux OS (xterm.js).
// Left pane:  HD inline circular avatar image (OSC 1337), `open /socials`, `open /portfolio`
// Right pane: `whoami` details, live OS/Bun renderer telemetry, and action buttons
// Supports full SGR mouse click + hover highlighting, keyboard navigation, and
// live re-rendering of the avatar via the real aarch64 Bun binary inside Alpine.
import type { HostCommand, KernelHandle } from 'unkernel/web';
import { profile } from '../data/profile';
import { whoamiLines } from '../data/whoami';
import type { BunRuntimeController } from './linux-bun';
import { getCachedBunMeta } from './linux-bun';
import {
  DEFAULT_BG,
  DEFAULT_RING,
  type RgbaImage,
  renderRgbaToIipOnHost,
  renderRgbaToLines,
} from './linux-image';

export interface TuiButtonHitbox {
  id: string;
  label: string;
  /** 1-based inclusive terminal cell bounds. */
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  url?: string;
  action: 'url' | 'bun-render' | 'mode' | 'shell' | 'help';
}

export interface TuiBridge {
  /** Current clickable button rectangles (updated on every render). */
  getHitboxes(): readonly TuiButtonHitbox[];
  /** True while the split-pane TUI owns the screen. */
  isActive(): boolean;
  /** Notify the TUI that xterm resized. */
  resize(cols: number, rows: number): void;
  /** Mark a URL button as already opened synchronously from the DOM click gesture. */
  markGestureOpened(id: string): void;
  /** Update the mouse hover cursor style on the xterm host element. */
  onHoverChange?: (pointer: boolean) => void;
  /** Request exiting back to shell (e.g. from header toggle button). */
  requestExit(): void;
}

type TuiImgMode = 'iip' | 'half' | 'ascii';

interface LinkItem {
  id: string;
  key: string;
  label: string;
  shortLabel: string;
  url: string;
  display: string;
  accent?: boolean;
  trackEvent?: { name: string; props?: Record<string, string> };
}

const AVATAR_SLOT_ID = 'ayman-tui-avatar';
const ESC = '\x1b';
const RESET = `${ESC}[0m`;
const BOLD = `${ESC}[1m`;
const FG_TEXT = `${ESC}[38;2;227;236;255m`;
const FG_MUTED = `${ESC}[38;2;147;168;201m`;
const FG_ACCENT = `${ESC}[38;2;131;170;255m`;
const FG_BORDER = `${ESC}[38;2;42;70;117m`;
const FG_DOT2 = `${ESC}[38;2;94;134;207m`;
const FG_DOT3 = `${ESC}[38;2;54;88;133m`;
const FG_GREEN = `${ESC}[38;2;94;227;161m`;
const FG_WARN = `${ESC}[38;2;255;196;130m`;
const BG_TERM = `${ESC}[48;2;13;30;56m`;

const BTN_NORMAL = `${ESC}[48;2;23;50;92;38;2;227;236;255m`;
const BTN_ACCENT = `${ESC}[48;2;131;170;255;38;2;8;22;43;1m`;
const BTN_HOVER = `${ESC}[48;2;179;206;255;38;2;8;22;43;1m`;
const BTN_ACTION = `${ESC}[48;2;20;44;82;38;2;131;170;255m`;

function absolute(href: string): string {
  if (typeof window === 'undefined') return href;
  return new URL(href, window.location.origin).href;
}

function pretty(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
}

const handle = `@${new URL(profile.links.twitter).pathname.replace(/^\/|\/$/g, '')}`;

function getSocialButtons(): LinkItem[] {
  return [
    {
      id: 'github',
      key: '1',
      label: '◆ GITHUB',
      shortLabel: 'GITHUB',
      url: profile.links.github,
      display: pretty(profile.links.github),
      trackEvent: {
        name: 'social_link_clicked',
        props: { platform: 'github' },
      },
    },
    {
      id: 'linkedin',
      key: '2',
      label: 'in LINKEDIN',
      shortLabel: 'LINKEDIN',
      url: profile.links.linkedin,
      display: pretty(profile.links.linkedin),
      trackEvent: {
        name: 'social_link_clicked',
        props: { platform: 'linkedin' },
      },
    },
    {
      id: 'x',
      key: '3',
      label: `X ${handle}`,
      shortLabel: handle,
      url: profile.links.twitter,
      display: handle,
      trackEvent: { name: 'social_link_clicked', props: { platform: 'x' } },
    },
  ];
}

function getPortfolioButtons(): LinkItem[] {
  const blogUrl = absolute(profile.links.blog);
  const projectsUrl = absolute('/me#projects');
  const cvUrl = absolute(profile.links.cv);
  return [
    {
      id: 'blog',
      key: '4',
      label: 'BLOG ->',
      shortLabel: 'BLOG',
      url: blogUrl,
      display: pretty(blogUrl),
    },
    {
      id: 'projects',
      key: '5',
      label: 'PROJECTS ->',
      shortLabel: 'PROJECTS',
      url: projectsUrl,
      display: pretty(projectsUrl),
    },
    {
      id: 'cv',
      key: '6',
      label: 'OPEN CV ->',
      shortLabel: 'CV ->',
      url: cvUrl,
      display: pretty(cvUrl),
      accent: true,
      trackEvent: { name: 'cv_clicked' },
    },
  ];
}

function visibleLength(s: string): number {
  const clean = s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  return [...clean].length;
}

function truncatePlain(s: string, max: number): string {
  const chars = [...s];
  if (chars.length <= max) return s;
  if (max <= 1) return chars.slice(0, max).join('');
  return `${chars.slice(0, max - 1).join('')}…`;
}

function padRight(rendered: string, width: number): string {
  const vis = visibleLength(rendered);
  if (vis >= width) return rendered;
  return `${rendered}${' '.repeat(width - vis)}`;
}

function centerText(rendered: string, width: number): string {
  const vis = visibleLength(rendered);
  if (vis >= width) return rendered;
  const left = Math.floor((width - vis) / 2);
  const right = width - vis - left;
  return `${' '.repeat(left)}${rendered}${' '.repeat(right)}`;
}

function wrapText(text: string, maxWidth: number, indent: number): string[] {
  const effective = Math.max(12, maxWidth - indent);
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (line && line.length + 1 + word.length > effective) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function renderPill(label: string, width: number, style: string): string {
  const inner = truncatePlain(label, Math.max(1, width - 2));
  const padded = centerText(inner, width);
  return `${style}${padded}${RESET}${BG_TERM}`;
}

function buildPaneHeader(title: string, width: number): string {
  const inner = Math.max(2, width - 2);
  const label = truncatePlain(` ${title} `, Math.max(0, inner - 2));
  const dashCount = Math.max(0, inner - 1 - [...label].length);
  return `${FG_BORDER}╭─${FG_ACCENT}${label}${FG_BORDER}${'─'.repeat(dashCount)}╮${RESET}${BG_TERM}`;
}

function buildPaneFooter(width: number): string {
  return `${FG_BORDER}╰${'─'.repeat(Math.max(0, width - 2))}╯${RESET}${BG_TERM}`;
}

export interface CreateTuiOptions {
  getVm: () => KernelHandle | undefined;
  bunRuntime: BunRuntimeController;
  getAvatarImage: () => Promise<RgbaImage>;
  openUrl: (url: string) => boolean;
  onStatus?: (message: string) => void;
}

export function createDashboardTui(opts: CreateTuiOptions): {
  command: HostCommand;
  bridge: TuiBridge;
} {
  let active = false;
  let currentHitboxes: TuiButtonHitbox[] = [];
  let activeResize: ((cols: number, rows: number) => void) | null = null;
  let activeRequestExit: (() => void) | null = null;
  let gestureOpened: { id: string; at: number } | null = null;

  // Persist Bun-rendered outputs across TUI reopenings in the same session.
  let bunTextCache: {
    width: number;
    height: number;
    mode: 'half' | 'ascii';
    lines: string[];
    version: string;
    ms: number;
  } | null = null;
  let bunIipCache: {
    width: number;
    height: number;
    seq: string;
    version: string;
    ms: number;
  } | null = null;

  const bridge: TuiBridge = {
    getHitboxes: () => currentHitboxes,
    isActive: () => active,
    resize: (cols, rows) => activeResize?.(cols, rows),
    markGestureOpened: (id) => {
      gestureOpened = { id, at: Date.now() };
    },
    requestExit: () => activeRequestExit?.(),
  };

  const command: HostCommand = async (ctx) => {
    const writer = ctx.stdout.getWriter();
    const reader = ctx.stdin.getReader();
    const decoder = new TextDecoder();

    let cols = Math.max(40, ctx.cols || 100);
    let rows = Math.max(18, ctx.rows || 28);
    let hoveredId: string | null = null;
    let focusedIndex = -1;
    let pressedId: string | null = null;
    let rightTab: 'whoami' | 'help' = 'whoami';
    let imgMode: TuiImgMode = 'iip';
    let busyBun = false;
    let statusMsg = 'click any button · b: bun render · m: mode · s: shell';
    let bunCachedVersion: string | null = opts.bunRuntime.getVersion();
    let avatarRgba: RgbaImage | null = null;
    let closed = false;
    let lastPlacedIipKey = '';
    let resolveDone!: () => void;
    const donePromise = new Promise<void>((res) => {
      resolveDone = res;
    });

    const socials = getSocialButtons();
    const portfolio = getPortfolioButtons();
    const allLinkMap = new Map<string, LinkItem>(
      [...socials, ...portfolio].map((item) => [item.id, item]),
    );

    const [cachedMeta, decodedAvatar] = await Promise.all([
      bunCachedVersion ? Promise.resolve(null) : getCachedBunMeta(),
      opts.getAvatarImage().catch(() => null),
    ]);
    if (!bunCachedVersion && cachedMeta) bunCachedVersion = cachedMeta.version;
    avatarRgba = decodedAvatar;

    const writeOut = async (text: string) => {
      if (closed) return;
      try {
        await writer.write(text);
      } catch {
        closed = true;
      }
    };

    const getAvatarGeometry = (leftInnerW: number, bodyH: number) => {
      // Reserve rows below avatar for status + socials + portfolio links with spacing.
      const maxH = Math.max(5, Math.min(10, bodyH - 13));
      const maxW = Math.max(12, Math.min(26, leftInnerW - 2));
      // Match JetBrains Mono cell aspect ratio (~2.12:1) so circle stays square.
      const targetH = Math.max(5, Math.min(maxH, Math.floor(maxW / 2.1)));
      const targetW = Math.min(maxW, Math.round(targetH * 2.12));
      return { width: targetW, height: targetH };
    };

    const resolveAvatarRender = async (
      targetW: number,
      targetH: number,
    ): Promise<{
      lines: string[];
      iipSeq: string | null;
      iipKey: string;
      engineLabel: string;
    }> => {
      if (imgMode === 'iip') {
        const blank = Array.from({ length: targetH }, () =>
          ' '.repeat(targetW),
        );
        if (
          bunIipCache &&
          bunIipCache.width === targetW &&
          bunIipCache.height === targetH
        ) {
          return {
            lines: blank,
            iipSeq: bunIipCache.seq,
            iipKey: `bun:${bunIipCache.version}:${targetW}x${targetH}:${bunIipCache.ms}`,
            engineLabel: `bun ${bunIipCache.version} HD (${bunIipCache.ms} ms)`,
          };
        }
        if (avatarRgba && typeof document !== 'undefined') {
          const { seq } = await renderRgbaToIipOnHost(avatarRgba, {
            width: targetW,
            height: targetH,
            circle: true,
            ring: DEFAULT_RING,
            id: AVATAR_SLOT_ID,
          });
          return {
            lines: blank,
            iipSeq: seq,
            iipKey: `host:${targetW}x${targetH}`,
            engineLabel: 'host-canvas HD (OSC 1337)',
          };
        }
        // Fallback for non-DOM environments (Node tests).
        return {
          lines: avatarRgba
            ? renderRgbaToLines(avatarRgba, {
                width: targetW,
                height: targetH,
                circle: true,
                bg: DEFAULT_BG,
                ring: DEFAULT_RING,
                mode: 'half',
              })
            : blank,
          iipSeq: null,
          iipKey: '',
          engineLabel: 'host-canvas (half)',
        };
      }

      if (
        bunTextCache &&
        bunTextCache.width === targetW &&
        bunTextCache.height === targetH &&
        bunTextCache.mode === imgMode
      ) {
        return {
          lines: bunTextCache.lines,
          iipSeq: null,
          iipKey: '',
          engineLabel: `bun ${bunTextCache.version} ${imgMode} (${bunTextCache.ms} ms)`,
        };
      }
      if (!avatarRgba) {
        return {
          lines: Array.from({ length: targetH }, (_, i) =>
            i === Math.floor(targetH / 2)
              ? centerText(`${FG_MUTED}[avatar]${RESET}${BG_TERM}`, targetW)
              : ' '.repeat(targetW),
          ),
          iipSeq: null,
          iipKey: '',
          engineLabel: 'unavailable',
        };
      }
      return {
        lines: renderRgbaToLines(avatarRgba, {
          width: targetW,
          height: targetH,
          circle: true,
          bg: DEFAULT_BG,
          ring: DEFAULT_RING,
          mode: imgMode,
        }),
        iipSeq: null,
        iipKey: '',
        engineLabel: `host-canvas (${imgMode})`,
      };
    };

    const renderFrame = async (clearScreen = false) => {
      if (closed) return;
      const hitboxes: TuiButtonHitbox[] = [];
      const stacked = cols < 76;
      const frameInnerW = Math.max(36, cols - 2);
      const bodyH = Math.max(14, rows - 4);

      const focusedId =
        focusedIndex >= 0 && focusedIndex < currentHitboxes.length
          ? currentHitboxes[focusedIndex]?.id
          : null;

      const styleFor = (id: string, kind: 'link' | 'accent' | 'action') => {
        if (hoveredId === id || focusedId === id) return BTN_HOVER;
        if (kind === 'accent') return BTN_ACCENT;
        if (kind === 'action') return BTN_ACTION;
        return BTN_NORMAL;
      };

      const registerBtn = (
        btn: Omit<TuiButtonHitbox, 'y1' | 'y2'>,
        row1Based: number,
      ) => {
        hitboxes.push({ ...btn, y1: row1Based, y2: row1Based });
      };

      const bunBadge = busyBun
        ? `${FG_WARN}bun: downloading…${RESET}${BG_TERM}`
        : opts.bunRuntime.isMounted()
          ? `${FG_GREEN}bun ${opts.bunRuntime.getVersion()} ready${RESET}${BG_TERM}`
          : bunCachedVersion
            ? `${FG_ACCENT}bun ${bunCachedVersion} cached${RESET}${BG_TERM}`
            : `${FG_MUTED}bun: on-demand${RESET}${BG_TERM}`;

      const topLeft = ` ${FG_ACCENT}● ${FG_DOT2}● ${FG_DOT3}●${RESET}${BG_TERM}  ${FG_TEXT}${BOLD}ayman@unkernel:~${RESET}${BG_TERM} `;
      const fullTopRight = ` ${FG_MUTED}alpine 3.24 · aarch64 · ${bunBadge} `;
      const shortTopRight = ` ${bunBadge} `;
      const topRight =
        visibleLength(topLeft) + visibleLength(fullTopRight) + 1 <= frameInnerW
          ? fullTopRight
          : visibleLength(topLeft) + visibleLength(shortTopRight) + 1 <=
              frameInnerW
            ? shortTopRight
            : '';
      const topDash = Math.max(
        0,
        frameInnerW - visibleLength(topLeft) - visibleLength(topRight),
      );
      const topBar =
        topRight || topDash > 0
          ? `${BG_TERM}${FG_BORDER}╭${topLeft}${FG_BORDER}${'─'.repeat(topDash)}${topRight}${FG_BORDER}╮${RESET}`
          : `${BG_TERM}${FG_BORDER}╭${padRight(` ${FG_TEXT}${BOLD}ayman@unkernel:~${RESET}${BG_TERM}`, frameInnerW)}${FG_BORDER}╮${RESET}`;

      const botLeft = ` ${FG_MUTED}${truncatePlain(statusMsg, Math.max(12, Math.floor(frameInnerW * 0.62)))}${RESET}${BG_TERM} `;
      const botRight = ` ${FG_ACCENT}Tab/↑↓${FG_MUTED} · ${FG_ACCENT}b${FG_MUTED}:bun · ${FG_ACCENT}m${FG_MUTED}:mode · ${FG_ACCENT}s${FG_MUTED}:shell `;
      const botDash = Math.max(
        1,
        frameInnerW - visibleLength(botLeft) - visibleLength(botRight),
      );
      const bottomBar =
        visibleLength(botLeft) + visibleLength(botRight) + 1 <= frameInnerW
          ? `${BG_TERM}${FG_BORDER}╰${botLeft}${FG_BORDER}${'─'.repeat(botDash)}${botRight}${FG_BORDER}╯${RESET}`
          : `${BG_TERM}${FG_BORDER}╰${padRight(botLeft, frameInnerW)}${FG_BORDER}╯${RESET}`;

      const screenLines: string[] = [topBar];
      let avatarPlacement: {
        row1: number;
        col1: number;
        seq: string;
        key: string;
      } | null = null;

      if (!stacked) {
        const leftW = Math.max(
          30,
          Math.min(40, Math.floor(frameInnerW * 0.36)),
        );
        const gapW = 1;
        const rightW = Math.max(30, frameInnerW - leftW - gapW);
        const leftInner = leftW - 2;
        const rightInner = rightW - 2;
        const leftStartCol = 3;
        const rightStartCol = 1 + leftW + gapW + 2;

        screenLines.push(
          `${BG_TERM}${FG_BORDER}│${buildPaneHeader('profile & links', leftW)}${' '.repeat(gapW)}${buildPaneHeader(rightTab === 'whoami' ? 'whoami & os' : 'commands & bun', rightW)}${FG_BORDER}│${RESET}`,
        );

        const leftRows: string[] = [];
        const leftContentStartRow = 3;
        const { width: avW, height: avH } = getAvatarGeometry(leftInner, bodyH);
        const {
          lines: avLines,
          iipSeq,
          iipKey,
          engineLabel,
        } = await resolveAvatarRender(avW, avH);

        if (iipSeq) {
          const avColOffset = Math.floor((leftInner - avW) / 2);
          avatarPlacement = {
            row1: leftContentStartRow,
            col1: leftStartCol + avColOffset,
            seq: iipSeq,
            key: `${iipKey}@${leftStartCol + avColOffset},${leftContentStartRow}`,
          };
        }

        for (const l of avLines) {
          leftRows.push(centerText(`${l}${BG_TERM}`, leftInner));
        }
        leftRows.push(
          centerText(
            `${FG_ACCENT}● ${FG_MUTED}Available to connect${RESET}${BG_TERM}`,
            leftInner,
          ),
        );
        leftRows.push('');

        leftRows.push(
          ` ${FG_ACCENT}> ${FG_TEXT}open /socials${RESET}${BG_TERM}`,
        );
        const halfBtnW = Math.floor((leftInner - 3) / 2);
        const fullBtnW = halfBtnW * 2 + 1;
        const socialRow1 = leftContentStartRow + leftRows.length;
        const gh = socials[0];
        const li = socials[1];
        const x = socials[2];
        const ghText = halfBtnW >= 12 ? gh.label : gh.shortLabel;
        const liText = halfBtnW >= 13 ? li.label : li.shortLabel;

        registerBtn(
          {
            id: gh.id,
            label: ghText,
            x1: leftStartCol + 1,
            x2: leftStartCol + halfBtnW,
            url: gh.url,
            action: 'url',
          },
          socialRow1,
        );
        registerBtn(
          {
            id: li.id,
            label: liText,
            x1: leftStartCol + 1 + halfBtnW + 1,
            x2: leftStartCol + 1 + halfBtnW + halfBtnW,
            url: li.url,
            action: 'url',
          },
          socialRow1,
        );
        leftRows.push(
          ` ${renderPill(ghText, halfBtnW, styleFor(gh.id, 'link'))} ${renderPill(liText, halfBtnW, styleFor(li.id, 'link'))}`,
        );

        if (bodyH >= 21) leftRows.push('');
        const socialRow2 = leftContentStartRow + leftRows.length;
        registerBtn(
          {
            id: x.id,
            label: x.label,
            x1: leftStartCol + 1,
            x2: leftStartCol + fullBtnW,
            url: x.url,
            action: 'url',
          },
          socialRow2,
        );
        leftRows.push(
          ` ${renderPill(x.label, fullBtnW, styleFor(x.id, 'link'))}`,
        );

        leftRows.push('');

        leftRows.push(
          ` ${FG_ACCENT}> ${FG_TEXT}open /portfolio${RESET}${BG_TERM}`,
        );
        const blog = portfolio[0];
        const proj = portfolio[1];
        const cv = portfolio[2];
        const blogText = halfBtnW >= 10 ? blog.label : blog.shortLabel;
        const projText = halfBtnW >= 13 ? proj.label : proj.shortLabel;
        const portRow1 = leftContentStartRow + leftRows.length;
        registerBtn(
          {
            id: blog.id,
            label: blogText,
            x1: leftStartCol + 1,
            x2: leftStartCol + halfBtnW,
            url: blog.url,
            action: 'url',
          },
          portRow1,
        );
        registerBtn(
          {
            id: proj.id,
            label: projText,
            x1: leftStartCol + 1 + halfBtnW + 1,
            x2: leftStartCol + 1 + halfBtnW + halfBtnW,
            url: proj.url,
            action: 'url',
          },
          portRow1,
        );
        leftRows.push(
          ` ${renderPill(blogText, halfBtnW, styleFor(blog.id, 'link'))} ${renderPill(projText, halfBtnW, styleFor(proj.id, 'link'))}`,
        );

        if (bodyH >= 21) leftRows.push('');
        const portRow2 = leftContentStartRow + leftRows.length;
        registerBtn(
          {
            id: cv.id,
            label: cv.label,
            x1: leftStartCol + 1,
            x2: leftStartCol + fullBtnW,
            url: cv.url,
            action: 'url',
          },
          portRow2,
        );
        leftRows.push(
          ` ${renderPill(cv.label, fullBtnW, styleFor(cv.id, 'accent'))}`,
        );

        // ── Right Pane (whoami / commands + OS actions) ───────────────────
        const rightRows: string[] = [];
        const maxInfoRows = Math.max(6, bodyH - 4);

        if (rightTab === 'whoami') {
          rightRows.push(
            ` ${FG_ACCENT}> ${FG_TEXT}${BOLD}whoami${RESET}${BG_TERM}`,
          );
          if (bodyH >= 23) rightRows.push('');
          for (const item of whoamiLines) {
            const tag = `[${item.tag}] `;
            const wrapped = wrapText(item.text, rightInner - 2, tag.length);
            wrapped.forEach((seg, idx) => {
              if (rightRows.length >= maxInfoRows) return;
              const prefix = idx === 0 ? tag : ' '.repeat(tag.length);
              if (item.tag === 'status') {
                rightRows.push(
                  ` ${FG_ACCENT}${prefix}${seg}${RESET}${BG_TERM}`,
                );
              } else {
                rightRows.push(
                  ` ${FG_MUTED}${prefix}${FG_TEXT}${seg}${RESET}${BG_TERM}`,
                );
              }
            });
          }
        } else {
          rightRows.push(
            ` ${FG_ACCENT}> ${FG_TEXT}${BOLD}help · embedded Alpine OS${RESET}${BG_TERM}`,
          );
          if (bodyH >= 23) rightRows.push('');
          const cmds: [string, string][] = [
            ['me', 'reopen this split-pane dashboard'],
            ['me --bun', 'run pure-Bun TUI (/opt/ayman/tui.ts)'],
            ['bun [args]', 'download Bun aarch64 on first use & run'],
            ['bunx <pkg>', 'run packages with Bun'],
            ['bun-cache', 'inspect or clear IndexedDB Bun cache'],
            ['img [file]', 'render HD/pixel/ascii/sixel (--bun)'],
            ['whoami', 'print profile summary in shell'],
            ['open <name>', 'open github, linkedin, x, blog, projects, cv'],
            ['ls /opt/ayman', 'avatar.png, img-render.ts, tui.ts'],
          ];
          const pad = Math.min(16, Math.max(12, Math.floor(rightInner * 0.28)));
          for (const [cmd, desc] of cmds) {
            if (rightRows.length >= maxInfoRows) break;
            rightRows.push(
              ` ${FG_ACCENT}${truncatePlain(cmd, pad - 1).padEnd(pad)}${FG_MUTED}${truncatePlain(desc, rightInner - pad - 2)}${RESET}${BG_TERM}`,
            );
          }
        }

        while (rightRows.length < bodyH - 4) rightRows.push('');
        rightRows.length = Math.min(rightRows.length, Math.max(0, bodyH - 4));

        rightRows.push(
          ` ${FG_BORDER}${'─'.repeat(Math.max(1, rightInner - 2))}${RESET}${BG_TERM}`,
        );
        rightRows.push(
          ` ${FG_MUTED}img renderer: ${FG_ACCENT}${truncatePlain(engineLabel, rightInner - 16)}${RESET}${BG_TERM}`,
        );
        rightRows.push('');

        const actionRow = leftContentStartRow + rightRows.length;
        const compactActions = rightInner < 58;
        const bunLabel = busyBun
          ? 'DOWNLOADING…'
          : opts.bunRuntime.isMounted()
            ? compactActions
              ? '▸ BUN'
              : '▸ BUN RENDER'
            : compactActions
              ? '▸ GET BUN'
              : '▸ GET BUN & RENDER';
        const modeLabel =
          imgMode === 'iip'
            ? compactActions
              ? 'HD'
              : 'MODE: HD'
            : imgMode === 'half'
              ? compactActions
                ? 'PIXEL'
                : 'MODE: PIXEL'
              : compactActions
                ? 'ASCII'
                : 'MODE: ASCII';
        const shellLabel = compactActions ? 'SHELL' : '>_ SHELL';
        const helpLabel =
          rightTab === 'whoami'
            ? compactActions
              ? '? HELP'
              : '? HELP'
            : compactActions
              ? '◀ BIO'
              : '◀ WHOAMI';

        const actionDefs: {
          id: string;
          label: string;
          action: TuiButtonHitbox['action'];
          kind: 'action' | 'accent';
        }[] = [
          {
            id: 'bun-render',
            label: bunLabel,
            action: 'bun-render',
            kind: 'action',
          },
          { id: 'mode', label: modeLabel, action: 'mode', kind: 'action' },
          { id: 'shell', label: shellLabel, action: 'shell', kind: 'action' },
          { id: 'help', label: helpLabel, action: 'help', kind: 'action' },
        ];

        let cursorX = 1;
        const renderedActions: string[] = [];
        for (const a of actionDefs) {
          const w = Math.min(
            a.label.length + 2,
            Math.max(6, rightInner - cursorX - 1),
          );
          if (cursorX + w > rightInner) break;
          registerBtn(
            {
              id: a.id,
              label: a.label,
              x1: rightStartCol + cursorX,
              x2: rightStartCol + cursorX + w - 1,
              action: a.action,
            },
            actionRow,
          );
          renderedActions.push(renderPill(a.label, w, styleFor(a.id, a.kind)));
          cursorX += w + 1;
        }
        rightRows.push(` ${renderedActions.join(' ')}`);

        for (let r = 0; r < bodyH; r++) {
          const lCell = padRight(leftRows[r] ?? '', leftInner);
          const rCell = padRight(rightRows[r] ?? '', rightInner);
          screenLines.push(
            `${BG_TERM}${FG_BORDER}││${RESET}${BG_TERM}${lCell}${FG_BORDER}│${' '.repeat(gapW)}│${RESET}${BG_TERM}${rCell}${FG_BORDER}││${RESET}`,
          );
        }

        screenLines.push(
          `${BG_TERM}${FG_BORDER}│${buildPaneFooter(leftW)}${' '.repeat(gapW)}${buildPaneFooter(rightW)}${FG_BORDER}│${RESET}`,
        );
      } else {
        const innerW = frameInnerW - 2;
        const startCol = 3;
        const startRow = 3;
        screenLines.push(
          `${BG_TERM}${FG_BORDER}│${buildPaneHeader('profile · details', frameInnerW)}${FG_BORDER}│${RESET}`,
        );
        const stackedRows: string[] = [];
        const avW = Math.max(10, Math.min(18, innerW - 2));
        const avH = Math.max(5, Math.floor(avW / 2.1));
        const {
          lines: avLines,
          iipSeq,
          iipKey,
        } = await resolveAvatarRender(avW, avH);
        if (iipSeq) {
          const avColOffset = Math.floor((innerW - avW) / 2);
          avatarPlacement = {
            row1: startRow,
            col1: startCol + avColOffset,
            seq: iipSeq,
            key: `${iipKey}@${startCol + avColOffset},${startRow}`,
          };
        }
        for (const l of avLines)
          stackedRows.push(centerText(`${l}${BG_TERM}`, innerW));
        stackedRows.push(
          centerText(
            `${FG_ACCENT}● ${FG_MUTED}Available to connect${RESET}${BG_TERM}`,
            innerW,
          ),
        );

        const btnW = Math.max(8, Math.floor((innerW - 4) / 3));
        const rowS = startRow + stackedRows.length;
        const sPills = socials.map((item, i) => {
          const x1 = startCol + 1 + i * (btnW + 1);
          registerBtn(
            {
              id: item.id,
              label: item.shortLabel,
              x1,
              x2: x1 + btnW - 1,
              url: item.url,
              action: 'url',
            },
            rowS,
          );
          return renderPill(item.shortLabel, btnW, styleFor(item.id, 'link'));
        });
        stackedRows.push(` ${sPills.join(' ')}`);

        const rowP = startRow + stackedRows.length;
        const pPills = portfolio.map((item, i) => {
          const x1 = startCol + 1 + i * (btnW + 1);
          registerBtn(
            {
              id: item.id,
              label: item.shortLabel,
              x1,
              x2: x1 + btnW - 1,
              url: item.url,
              action: 'url',
            },
            rowP,
          );
          return renderPill(
            item.shortLabel,
            btnW,
            styleFor(item.id, item.accent ? 'accent' : 'link'),
          );
        });
        stackedRows.push(` ${pPills.join(' ')}`);

        for (const item of whoamiLines) {
          if (stackedRows.length >= bodyH - 2) break;
          const prefix = `[${item.tag}] `;
          const line = truncatePlain(prefix + item.text, innerW - 2);
          stackedRows.push(
            ` ${item.tag === 'status' ? FG_ACCENT : FG_TEXT}${line}${RESET}${BG_TERM}`,
          );
        }

        const rowA = startRow + Math.min(stackedRows.length, bodyH - 1);
        const halfA = Math.floor((innerW - 3) / 2);
        registerBtn(
          {
            id: 'bun-render',
            label: '▸ BUN RENDER',
            x1: startCol + 1,
            x2: startCol + halfA,
            action: 'bun-render',
          },
          rowA,
        );
        registerBtn(
          {
            id: 'shell',
            label: '>_ SHELL',
            x1: startCol + 2 + halfA,
            x2: startCol + 1 + halfA * 2,
            action: 'shell',
          },
          rowA,
        );
        stackedRows.push(
          ` ${renderPill('▸ BUN RENDER', halfA, styleFor('bun-render', 'action'))} ${renderPill('>_ SHELL', halfA, styleFor('shell', 'action'))}`,
        );

        for (let r = 0; r < bodyH; r++) {
          const cell = padRight(stackedRows[r] ?? '', innerW);
          screenLines.push(
            `${BG_TERM}${FG_BORDER}││${RESET}${BG_TERM}${cell}${FG_BORDER}││${RESET}`,
          );
        }
        screenLines.push(
          `${BG_TERM}${FG_BORDER}│${buildPaneFooter(frameInnerW)}${FG_BORDER}│${RESET}`,
        );
      }

      screenLines.push(bottomBar);
      currentHitboxes = hitboxes;

      let output = `${clearScreen ? `${ESC}[2J` : ''}${ESC}[H${screenLines.join('\r\n')}`;

      // Place or clear the HD OSC 1337 avatar overlay only when geometry/image changed
      // (avoids unnecessary base64 re-transmission on button hover redraws!).
      if (avatarPlacement) {
        if (avatarPlacement.key !== lastPlacedIipKey || clearScreen) {
          output += `${ESC}[${avatarPlacement.row1};${avatarPlacement.col1}H${avatarPlacement.seq}`;
          lastPlacedIipKey = avatarPlacement.key;
        }
      } else if (lastPlacedIipKey) {
        output += `${ESC}]1337;Clear=${AVATAR_SLOT_ID}\x07`;
        lastPlacedIipKey = '';
      }

      await writeOut(output);
    };

    const runBunAvatarRender = async () => {
      if (busyBun || closed) return;
      const vm = opts.getVm();
      if (!vm) return;

      busyBun = true;
      statusMsg = 'downloading/preparing Bun aarch64…';
      await renderFrame();

      try {
        const info = await opts.bunRuntime.ensureMounted({
          signal: ctx.signal,
          onProgress: (msg) => {
            statusMsg = msg;
            opts.onStatus?.(msg);
            void renderFrame();
          },
        });
        if (closed) return;
        bunCachedVersion = info.version;

        const frameInnerW = Math.max(36, cols - 2);
        const leftW = Math.max(
          30,
          Math.min(40, Math.floor(frameInnerW * 0.36)),
        );
        const bodyH = Math.max(14, rows - 4);
        const { width: avW, height: avH } = getAvatarGeometry(leftW - 2, bodyH);

        statusMsg = `running bun ${info.version} /opt/ayman/img-render.ts (--mode ${imgMode})…`;
        await renderFrame();

        const cliArgs = [
          '/opt/ayman/img-render.ts',
          '/opt/ayman/avatar.png',
          '--circle',
          '--width',
          String(avW),
          '--height',
          String(avH),
          '--mode',
          imgMode,
        ];
        if (imgMode === 'iip') {
          cliArgs.push('--id', AVATAR_SLOT_ID, '--no-reserve');
        }

        const t0 = performance.now();
        const res = await vm.exec('/usr/local/bin/bun', cliArgs, {
          signal: ctx.signal,
        });
        const elapsed = Math.round(performance.now() - t0);

        if (res.exitCode !== 0) {
          throw new Error(res.stderr.trim() || `exit code ${res.exitCode}`);
        }

        if (imgMode === 'iip') {
          bunIipCache = {
            width: avW,
            height: avH,
            seq: res.stdout.trim(),
            version: info.version,
            ms: elapsed,
          };
          lastPlacedIipKey = ''; // force repaint with Bun's newly generated HD PNG
        } else {
          bunTextCache = {
            width: avW,
            height: avH,
            mode: imgMode,
            lines: res.stdout.replace(/\r?\n$/, '').split(/\r?\n/),
            version: info.version,
            ms: elapsed,
          };
        }

        const modeName = imgMode === 'iip' ? 'HD PNG' : imgMode;
        statusMsg = `rendered ${modeName} by real bun ${info.version} (aarch64) in ${elapsed} ms`;
        opts.onStatus?.(
          `alpine 3.24 · bun ${info.version} · ${modeName} rendered in ${elapsed} ms`,
        );
      } catch (err) {
        console.error('[ayman-os] bun render failed:', err);
        const msg = err instanceof Error ? err.message : String(err);
        statusMsg = `bun render failed: ${msg}`;
        opts.onStatus?.(statusMsg);
      } finally {
        busyBun = false;
        await renderFrame();
      }
    };

    const activateButton = async (btn: TuiButtonHitbox) => {
      if (btn.action === 'url' && btn.url) {
        const item = allLinkMap.get(btn.id);
        const alreadyOpened =
          gestureOpened &&
          gestureOpened.id === btn.id &&
          Date.now() - gestureOpened.at < 400;
        let opened = true;
        if (!alreadyOpened) {
          opened = opts.openUrl(btn.url);
        }
        if (item?.trackEvent) {
          (
            window as {
              posthog?: {
                capture(event: string, props?: Record<string, string>): void;
              };
            }
          ).posthog?.capture(item.trackEvent.name, item.trackEvent.props);
        }
        statusMsg = opened
          ? `opened ${item?.display ?? btn.url}`
          : `popup blocked — click again or run: open ${btn.id}`;
        await renderFrame();
        return;
      }

      if (btn.action === 'bun-render') {
        void runBunAvatarRender();
        return;
      }

      if (btn.action === 'mode') {
        imgMode =
          imgMode === 'iip' ? 'half' : imgMode === 'half' ? 'ascii' : 'iip';
        const label =
          imgMode === 'iip'
            ? 'HD Retina inline image (OSC 1337)'
            : imgMode === 'half'
              ? 'retro 24-bit ANSI half-blocks'
              : 'colored ASCII';
        statusMsg = `image mode: ${label}`;
        await renderFrame();
        return;
      }

      if (btn.action === 'help') {
        rightTab = rightTab === 'whoami' ? 'help' : 'whoami';
        statusMsg =
          rightTab === 'help'
            ? 'showing OS commands & Bun guide'
            : 'showing whoami details';
        await renderFrame();
        return;
      }

      if (btn.action === 'shell') {
        closed = true;
        resolveDone();
      }
    };

    const findHitbox = (
      col: number,
      row: number,
    ): TuiButtonHitbox | undefined =>
      currentHitboxes.find(
        (b) => col >= b.x1 && col <= b.x2 && row >= b.y1 && row <= b.y2,
      );

    active = true;
    activeResize = (newCols, newRows) => {
      cols = Math.max(40, newCols);
      rows = Math.max(18, newRows);
      lastPlacedIipKey = '';
      void renderFrame(true);
    };
    activeRequestExit = () => {
      closed = true;
      resolveDone();
    };

    await writeOut(
      `${ESC}[?1049h${ESC}[?25l${ESC}[?1000h${ESC}[?1003h${ESC}[?1006h${ESC}[2J`,
    );
    await renderFrame(true);

    let pending = '';
    const readLoop = (async () => {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done || closed) break;
        pending += decoder.decode(value, { stream: true });

        while (pending.length > 0 && !closed) {
          if (pending.startsWith(`${ESC}[<`)) {
            const match = pending.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
            if (!match) {
              if (pending.length > 24) pending = pending.slice(3);
              else break;
              continue;
            }
            pending = pending.slice(match[0].length);
            const code = Number.parseInt(match[1], 10);
            const col = Number.parseInt(match[2], 10);
            const row = Number.parseInt(match[3], 10);
            const kind = match[4];
            const hit = findHitbox(col, row);

            const isMove = (code & 32) !== 0;
            const isLeft = (code & 3) === 0 && (code & 64) === 0;

            if (isMove) {
              const nextHover = hit?.id ?? null;
              if (nextHover !== hoveredId) {
                hoveredId = nextHover;
                bridge.onHoverChange?.(nextHover !== null);
                await renderFrame();
              }
            } else if (isLeft && kind === 'M') {
              pressedId = hit?.id ?? null;
              if (hit) {
                hoveredId = hit.id;
                focusedIndex = currentHitboxes.findIndex(
                  (b) => b.id === hit.id,
                );
                await renderFrame();
              }
            } else if (isLeft && kind === 'm') {
              if (hit && hit.id === pressedId) {
                await activateButton(hit);
              }
              pressedId = null;
            }
            continue;
          }

          if (pending.startsWith(`${ESC}[`)) {
            const csi = pending.match(/^\x1b\[[0-9;?]*[A-Za-z~]/);
            if (!csi) {
              if (pending.length > 16) pending = pending.slice(2);
              else break;
              continue;
            }
            pending = pending.slice(csi[0].length);
            const seq = csi[0];
            if (
              seq === `${ESC}[A` ||
              seq === `${ESC}[D` ||
              seq === `${ESC}[Z`
            ) {
              if (currentHitboxes.length > 0) {
                focusedIndex =
                  focusedIndex <= 0
                    ? currentHitboxes.length - 1
                    : focusedIndex - 1;
                hoveredId = null;
                await renderFrame();
              }
            } else if (seq === `${ESC}[B` || seq === `${ESC}[C`) {
              if (currentHitboxes.length > 0) {
                focusedIndex = (focusedIndex + 1) % currentHitboxes.length;
                hoveredId = null;
                await renderFrame();
              }
            }
            continue;
          }

          const ch = pending[0];
          pending = pending.slice(1);

          if (
            ch === '\x03' ||
            ch === '\x04' ||
            ch === 'q' ||
            ch === 'Q' ||
            ch === 's' ||
            ch === 'S'
          ) {
            closed = true;
            resolveDone();
            break;
          }
          if (ch === ESC && pending.length === 0) {
            closed = true;
            resolveDone();
            break;
          }
          if (ch === '\t') {
            if (currentHitboxes.length > 0) {
              focusedIndex = (focusedIndex + 1) % currentHitboxes.length;
              hoveredId = null;
              await renderFrame();
            }
            continue;
          }
          if (ch === '\r' || ch === '\n' || ch === ' ') {
            const target =
              (focusedIndex >= 0 ? currentHitboxes[focusedIndex] : null) ??
              (hoveredId
                ? currentHitboxes.find((b) => b.id === hoveredId)
                : null);
            if (target) await activateButton(target);
            continue;
          }
          if (ch === 'b' || ch === 'B') {
            void runBunAvatarRender();
            continue;
          }
          if (ch === 'm' || ch === 'M') {
            const modeBtn = currentHitboxes.find((b) => b.id === 'mode');
            if (modeBtn) await activateButton(modeBtn);
            continue;
          }
          if (ch === '?' || ch === 'h' || ch === 'H') {
            const helpBtn = currentHitboxes.find((b) => b.id === 'help');
            if (helpBtn) await activateButton(helpBtn);
            continue;
          }
          const numTarget = [...socials, ...portfolio].find(
            (item) => item.key === ch,
          );
          if (numTarget) {
            const hit = currentHitboxes.find((b) => b.id === numTarget.id);
            if (hit) await activateButton(hit);
          }
        }
      }
      resolveDone();
    })();

    const onAbort = () => {
      closed = true;
      resolveDone();
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });

    await donePromise;
    await Promise.race([
      readLoop.catch(() => {}),
      new Promise((r) => setTimeout(r, 20)),
    ]);

    ctx.signal.removeEventListener('abort', onAbort);
    active = false;
    activeResize = null;
    activeRequestExit = null;
    currentHitboxes = [];
    bridge.onHoverChange?.(false);

    try {
      await writer.write(
        `${ESC}]1337;Clear=${AVATAR_SLOT_ID}\x07${ESC}[?1003l${ESC}[?1000l${ESC}[?1006l${ESC}[?25h${ESC}[?1049l${RESET}`,
      );
    } catch {
      // Process already terminated.
    }
    reader.cancel().catch(() => {});
    reader.releaseLock();
    writer.releaseLock();
    return 0;
  };

  return { command, bridge };
}

// ── Pure-Bun standalone TUI mounted at /opt/ayman/tui.ts (`me --bun`) ──────

export const BUN_TUI_SOURCE = `#!/usr/local/bin/bun
// Pure-Bun split-pane TUI running directly inside Alpine Linux (aarch64).
// Launch with: \`me --bun\` or \`bun /opt/ayman/tui.ts\`
import { readFileSync } from 'node:fs';

interface ProfileData {
  links: { id: string; label: string; url: string; group: 'socials' | 'portfolio'; accent?: boolean }[];
  whoami: { tag: string; text: string }[];
}

const data = JSON.parse(readFileSync('/opt/ayman/profile.json', 'utf8')) as ProfileData;
const ESC = '\\x1b';
const RESET = \`\${ESC}[0m\`;
const FG_TEXT = \`\${ESC}[38;2;227;236;255m\`;
const FG_MUTED = \`\${ESC}[38;2;147;168;201m\`;
const FG_ACCENT = \`\${ESC}[38;2;131;170;255m\`;
const FG_BORDER = \`\${ESC}[38;2;42;70;117m\`;
const BG_TERM = \`\${ESC}[48;2;13;30;56m\`;
const BTN_NORMAL = \`\${ESC}[48;2;23;50;92;38;2;227;236;255m\`;
const BTN_ACCENT = \`\${ESC}[48;2;131;170;255;38;2;8;22;43;1m\`;
const BTN_HOVER = \`\${ESC}[48;2;179;206;255;38;2;8;22;43;1m\`;

const cols = Math.max(60, process.stdout.columns || 100);
const rows = Math.max(20, process.stdout.rows || 28);
const leftW = Math.max(30, Math.min(38, Math.floor((cols - 3) * 0.36)));
const rightW = Math.max(28, cols - 3 - leftW);
const avW = Math.min(22, leftW - 4);
const avH = Math.max(6, Math.min(10, Math.floor(avW / 2.1)));

const imgProc = Bun.spawnSync([
  '/usr/local/bin/bun',
  '/opt/ayman/img-render.ts',
  '/opt/ayman/avatar.png',
  '--circle',
  '--mode',
  'iip',
  '--id',
  'bun-tui-avatar',
  '--no-reserve',
  '--width',
  String(avW),
  '--height',
  String(avH),
]);
const avatarIip = new TextDecoder().decode(imgProc.stdout).trim();

const visLen = (s: string) =>
  [...s.replace(/\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)/g, '').replace(/\\x1b\\[[0-9;?]*[A-Za-z]/g, '')].length;
const padR = (s: string, w: number) => s + ' '.repeat(Math.max(0, w - visLen(s)));
const center = (s: string, w: number) => {
  const pad = Math.max(0, w - visLen(s));
  return ' '.repeat(Math.floor(pad / 2)) + s + ' '.repeat(pad - Math.floor(pad / 2));
};

type Hitbox = { id: string; url?: string; x1: number; x2: number; y: number };
let hitboxes: Hitbox[] = [];
let hoverId: string | null = null;
let status = \`pure Bun \${Bun.version} HD TUI · click a button or press q for shell\`;
let placedImg = false;

function draw() {
  hitboxes = [];
  const leftInner = leftW - 2;
  const rightInner = rightW - 2;
  const bodyH = rows - 4;
  const leftRows: string[] = [];

  for (let i = 0; i < avH; i++) leftRows.push(' '.repeat(leftInner));
  leftRows.push(center(\`\${FG_ACCENT}● \${FG_MUTED}Available to connect\${RESET}\${BG_TERM}\`, leftInner));
  leftRows.push('');

  const addGroup = (title: string, items: ProfileData['links']) => {
    leftRows.push(\` \${FG_ACCENT}> \${FG_TEXT}open /\${title}\${RESET}\${BG_TERM}\`);
    const btnW = leftInner - 2;
    for (const item of items) {
      const y = 3 + leftRows.length;
      hitboxes.push({ id: item.id, url: item.url, x1: 4, x2: 3 + btnW, y });
      const style = hoverId === item.id ? BTN_HOVER : item.accent ? BTN_ACCENT : BTN_NORMAL;
      leftRows.push(\` \${style}\${center(item.label, btnW)}\${RESET}\${BG_TERM}\`);
    }
    leftRows.push('');
  };

  addGroup('socials', data.links.filter((l) => l.group === 'socials'));
  addGroup('portfolio', data.links.filter((l) => l.group === 'portfolio'));

  const rightRows: string[] = [\` \${FG_ACCENT}> \${FG_TEXT}whoami (Bun \${Bun.version} on \${process.arch})\${RESET}\${BG_TERM}\`, ''];
  for (const line of data.whoami) {
    const tag = \`[\${line.tag}] \`;
    const max = Math.max(16, rightInner - 2 - tag.length);
    const words = line.text.split(/\\s+/);
    let cur = '';
    let first = true;
    for (const w of words) {
      if (cur && cur.length + 1 + w.length > max) {
        rightRows.push(\` \${line.tag === 'status' ? FG_ACCENT : FG_MUTED}\${first ? tag : ' '.repeat(tag.length)}\${line.tag === 'status' ? FG_ACCENT : FG_TEXT}\${cur}\${RESET}\${BG_TERM}\`);
        cur = w;
        first = false;
      } else cur = cur ? \`\${cur} \${w}\` : w;
    }
    if (cur) rightRows.push(\` \${line.tag === 'status' ? FG_ACCENT : FG_MUTED}\${first ? tag : ' '.repeat(tag.length)}\${line.tag === 'status' ? FG_ACCENT : FG_TEXT}\${cur}\${RESET}\${BG_TERM}\`);
  }

  const lines: string[] = [];
  lines.push(\`\${BG_TERM}\${FG_BORDER}╭─ \${FG_ACCENT}bun \${Bun.version} HD TUI \${FG_BORDER}\${'─'.repeat(Math.max(0, cols - 21))}╮\${RESET}\`);
  lines.push(\`\${BG_TERM}\${FG_BORDER}│╭─ \${FG_ACCENT}profile & links \${FG_BORDER}\${'─'.repeat(Math.max(0, leftW - 20))}╮ ╭─ \${FG_ACCENT}whoami \${FG_BORDER}\${'─'.repeat(Math.max(0, rightW - 11))}╮│\${RESET}\`);
  for (let r = 0; r < bodyH; r++) {
    lines.push(\`\${BG_TERM}\${FG_BORDER}││\${RESET}\${BG_TERM}\${padR(leftRows[r] ?? '', leftInner)}\${FG_BORDER}│ │\${RESET}\${BG_TERM}\${padR(rightRows[r] ?? '', rightInner)}\${FG_BORDER}││\${RESET}\`);
  }
  lines.push(\`\${BG_TERM}\${FG_BORDER}│╰\${'─'.repeat(leftW - 2)}╯ ╰\${'─'.repeat(rightW - 2)}╯│\${RESET}\`);
  lines.push(\`\${BG_TERM}\${FG_BORDER}╰ \${FG_MUTED}\${padR(status, cols - 4)}\${FG_BORDER} ╯\${RESET}\`);
  let out = \`\${ESC}[H\${lines.join('\\r\\n')}\`;
  if (!placedImg && avatarIip) {
    const col1 = 3 + Math.floor((leftInner - avW) / 2);
    out += \`\${ESC}[3;\${col1}H\${avatarIip}\`;
    placedImg = true;
  }
  process.stdout.write(out);
}

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdout.write(\`\${ESC}[?1049h\${ESC}[?25l\${ESC}[?1000h\${ESC}[?1003h\${ESC}[?1006h\${ESC}[2J\`);
draw();

const cleanup = () => {
  process.stdout.write(\`\${ESC}]1337;Clear=bun-tui-avatar\\x07\${ESC}[?1003l\${ESC}[?1000l\${ESC}[?1006l\${ESC}[?25h\${ESC}[?1049l\${RESET}\`);
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.exit(0);
};

process.stdin.on('data', (chunk: Buffer) => {
  const s = chunk.toString('utf8');
  if (s === 'q' || s === 'Q' || s === '\\x03' || s === '\\x1b') cleanup();
  const m = s.match(/\\x1b\\[<(\\d+);(\\d+);(\\d+)([Mm])/);
  if (!m) return;
  const code = Number.parseInt(m[1], 10);
  const x = Number.parseInt(m[2], 10);
  const y = Number.parseInt(m[3], 10);
  const hit = hitboxes.find((h) => x >= h.x1 && x <= h.x2 && y === h.y);
  if ((code & 32) !== 0) {
    if ((hit?.id ?? null) !== hoverId) {
      hoverId = hit?.id ?? null;
      draw();
    }
  } else if (m[4] === 'm' && hit?.url) {
    Bun.spawnSync(['/run/kw/bin/kw-open-url', hit.url]);
    status = \`opened \${hit.url}\`;
    draw();
  }
});
`;
