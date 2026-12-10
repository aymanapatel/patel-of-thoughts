// Guest programs for the /me Linux shell. Each runs on the host (this page)
// when the guest executes it, so the shell can print the same profile the
// animated terminal shows, from the same data.
import type { CommandsOption, HostCommandContext } from 'unkernel/web';
import { profile } from '../data/profile';
import { whoamiLines } from '../data/whoami';

const ESC = '\x1b';
const accent = (s: string) => `${ESC}[34m${s}${ESC}[39m`;
const muted = (s: string) => `${ESC}[90m${s}${ESC}[39m`;
const bold = (s: string) => `${ESC}[1m${s}${ESC}[22m`;
// OSC 8 hyperlink: xterm renders `label` as a clickable link to `url`.
const link = (url: string, label: string) => `${ESC}]8;;${url}${ESC}\\${label}${ESC}]8;;${ESC}\\`;

interface Target {
  name: string;
  label: string;
  url: string;
  display: string;
}

function absolute(href: string): string {
  return new URL(href, window.location.origin).href;
}

function pretty(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
}

const handle = `@${new URL(profile.links.twitter).pathname.replace(/^\/|\/$/g, '')}`;

const socials: Target[] = [
  { name: 'github', label: 'GitHub', url: profile.links.github, display: pretty(profile.links.github) },
  { name: 'linkedin', label: 'LinkedIn', url: profile.links.linkedin, display: pretty(profile.links.linkedin) },
  { name: 'x', label: 'X', url: profile.links.twitter, display: handle },
];

const portfolio: Target[] = [
  { name: 'blog', label: 'Blog', url: absolute(profile.links.blog), display: pretty(absolute(profile.links.blog)) },
  { name: 'projects', label: 'Projects', url: absolute('/me#projects'), display: pretty(absolute('/me#projects')) },
  { name: 'cv', label: 'CV', url: absolute(profile.links.cv), display: pretty(absolute(profile.links.cv)) },
];

const targets = [...socials, ...portfolio];

/** Same-page anchors scroll; everything else opens in a new tab. */
export function openLink(url: string): boolean {
  const target = new URL(url, window.location.href);
  if (target.origin === window.location.origin && target.pathname === window.location.pathname && target.hash) {
    document.querySelector(target.hash)?.scrollIntoView({ behavior: 'smooth' });
    return true;
  }
  const opened = window.open(target.href, '_blank');
  if (opened) opened.opener = null;
  return opened !== null;
}

function width(ctx: HostCommandContext): number {
  return Math.max(20, Math.min(ctx.cols || 80, 100));
}

function wrap(text: string, columns: number, indent: number): string {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > columns - indent) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.join(`\n${' '.repeat(indent)}`);
}

function table(ctx: HostCommandContext, rows: Target[]): string {
  const pad = Math.max(...rows.map((row) => row.name.length)) + 2;
  const fits = rows.every((row) => 2 + pad + row.display.length <= width(ctx));
  return `${rows
    .map((row) =>
      fits
        ? `  ${accent(row.name.padEnd(pad))}${link(row.url, row.display)}`
        : `  ${accent(row.name)}\n    ${link(row.url, row.display)}`,
    )
    .join('\n')}\n`;
}

function whoami(ctx: HostCommandContext): string {
  const columns = width(ctx);
  // Narrow terminals drop the hanging indent, as the page does on mobile.
  const hang = columns >= 50;
  return `${whoamiLines
    .map((line) => {
      const tag = `[${line.tag}] `;
      const body = hang
        ? wrap(line.text, columns, tag.length)
        : wrap(tag + line.text, columns, 0).slice(tag.length);
      return line.tag === 'status' ? accent(tag + body) : `${muted(tag)}${body}`;
    })
    .join('\n')}\n`;
}

function help(): string {
  const rows: [string, string][] = [
    ['whoami', 'who I am'],
    ['open /socials', 'GitHub, LinkedIn, X'],
    ['open /portfolio', 'blog, projects, CV'],
    ['open <name>', `open one of: ${targets.map((t) => t.name).join(', ')}`],
    ['help', 'this list'],
    ['poweroff', 'shut the machine down'],
  ];
  const pad = Math.max(...rows.map(([name]) => name.length)) + 2;
  return [
    bold("ayman's shell"),
    ...rows.map(([name, what]) => `  ${accent(name.padEnd(pad))}${muted(what)}`),
    muted('  …plus the usual busybox tools: ls, cat, uname, top, vi'),
    '',
  ].join('\n');
}

function open(ctx: HostCommandContext, name = ctx.args[0] ?? ''): string | { exitCode: number } {
  const arg = name.replace(/^\.?\/+/, '').toLowerCase();
  if (arg === 'socials') return table(ctx, socials);
  if (arg === 'portfolio') return table(ctx, portfolio);
  const target = targets.find((t) => t.name === arg);
  if (!target) {
    const writer = ctx.stderr.getWriter();
    writer.write(`open: ${arg ? `no such page: ${arg}` : 'missing name'}\ntry: open /socials, open /portfolio, or open ${targets.map((t) => t.name).join('|')}\n`);
    writer.releaseLock();
    return { exitCode: 1 };
  }
  const opened = openLink(target.url);
  return opened
    ? `opening ${link(target.url, target.display)}\n`
    : `popup blocked, click to open: ${link(target.url, target.display)}\n`;
}

export const profileCommands: CommandsOption = {
  help,
  whoami,
  socials: (ctx) => table(ctx, socials),
  portfolio: (ctx) => table(ctx, portfolio),
  open: (ctx) => open(ctx),
  cv: (ctx) => open(ctx, 'cv'),
};

export const welcome = `${muted('# a real Linux kernel, compiled to WebAssembly, running in this tab')}\r\n${muted('# type ')}${accent('help')}${muted(' to look around, or try ')}${accent('whoami')}${muted(' and ')}${accent('open /socials')}\r\n`;
