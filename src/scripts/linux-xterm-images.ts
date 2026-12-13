// Lightweight OSC 1337 (iTerm2 Inline Image Protocol) renderer for xterm.js v6.
// Renders full-resolution Retina inline images pinned to exact terminal cell
// coordinates in both the normal scrollback buffer and the alternate TUI buffer.
import type { IDisposable, Terminal } from '@xterm/xterm';

interface PlacedImage {
  id: string;
  buffer: 'normal' | 'alternate';
  /** 0-based column in the terminal grid. */
  col: number;
  /** 0-based absolute line index in the buffer (`baseY + cursorY`). */
  line: number;
  widthCols: number;
  heightRows: number;
  preserveAspectRatio: boolean;
  el: HTMLImageElement;
  objectUrl: string;
}

function parseParams(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}

function base64ToBlobUrl(b64: string): string | null {
  try {
    const clean = b64.replace(/\s+/g, '');
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    // Sniff common image MIME types.
    let mime = 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8) mime = 'image/jpeg';
    else if (bytes[0] === 0x47 && bytes[1] === 0x49) mime = 'image/gif';
    else if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45
    ) {
      mime = 'image/webp';
    }
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return null;
  }
}

export interface XtermImageController extends IDisposable {
  clear(buffer?: 'normal' | 'alternate' | 'all'): void;
  relayout(): void;
}

/**
 * Registers an `OSC 1337` inline image handler directly on `term` so Linux
 * programs (like `me`, `img`, or `bun /opt/ayman/img-render.ts`) can render
 * crisp full-resolution images inline inside xterm.js.
 */
export function attachXtermImageRenderer(term: Terminal): XtermImageController {
  const screenEl = term.element?.querySelector<HTMLElement>('.xterm-screen');
  const layer = document.createElement('div');
  layer.className = 'xterm-inline-image-layer';
  layer.style.position = 'absolute';
  layer.style.inset = '0';
  layer.style.pointerEvents = 'none';
  layer.style.overflow = 'hidden';
  layer.style.zIndex = '6';

  if (screenEl) {
    if (getComputedStyle(screenEl).position === 'static') {
      screenEl.style.position = 'relative';
    }
    screenEl.appendChild(layer);
  }

  const images = new Map<string, PlacedImage>();
  let seq = 0;

  const removeImage = (key: string) => {
    const item = images.get(key);
    if (!item) return;
    item.el.remove();
    URL.revokeObjectURL(item.objectUrl);
    images.delete(key);
  };

  const clear = (scope: 'normal' | 'alternate' | 'all' = 'all') => {
    for (const [key, item] of images) {
      if (scope === 'all' || item.buffer === scope) {
        removeImage(key);
      }
    }
  };

  const cellMetrics = () => {
    const host = screenEl ?? term.element;
    const width = host ? host.clientWidth : 0;
    const height = host ? host.clientHeight : 0;
    return {
      cellW: term.cols > 0 ? width / term.cols : 8,
      cellH: term.rows > 0 ? height / term.rows : 16,
    };
  };

  const relayout = () => {
    const activeBuf = term.buffer.active;
    const activeType = activeBuf.type;
    const viewportY = activeBuf.viewportY;
    const { cellW, cellH } = cellMetrics();

    for (const item of images.values()) {
      if (item.buffer !== activeType) {
        item.el.style.display = 'none';
        continue;
      }
      const relRow = item.line - viewportY;
      if (relRow + item.heightRows <= 0 || relRow >= term.rows) {
        item.el.style.display = 'none';
        continue;
      }
      item.el.style.display = 'block';
      item.el.style.left = `${Math.round(item.col * cellW)}px`;
      item.el.style.top = `${Math.round(relRow * cellH)}px`;
      item.el.style.width = `${Math.round(item.widthCols * cellW)}px`;
      item.el.style.height = `${Math.round(item.heightRows * cellH)}px`;
    }
  };

  const oscDisposable = term.parser.registerOscHandler(1337, (data) => {
    if (data.startsWith('Clear=')) {
      const target = data.slice('Clear='.length).trim();
      if (target === 'all' || target === 'normal' || target === 'alternate') {
        clear(target);
      } else if (target) {
        removeImage(target);
      }
      return true;
    }

    if (!data.startsWith('File=')) return false;
    const colon = data.indexOf(':');
    if (colon === -1) return false;

    const params = parseParams(data.slice('File='.length, colon));
    if (params.inline !== '1') return false;

    const payload = data.slice(colon + 1);
    const objectUrl = base64ToBlobUrl(payload);
    if (!objectUrl) return true;

    const buf = term.buffer.active;
    const bufType = buf.type;
    const key = params.id || `img-${++seq}`;
    removeImage(key);

    const widthCols = Math.max(
      1,
      Number.parseInt(params.width ?? '20', 10) || 20,
    );
    const heightRows = Math.max(
      1,
      Number.parseInt(params.height ?? '10', 10) || 10,
    );
    const preserveAspectRatio = params.preserveAspectRatio !== '0';

    const img = document.createElement('img');
    img.src = objectUrl;
    img.alt = '';
    img.decoding = 'async';
    img.style.position = 'absolute';
    img.style.objectFit = preserveAspectRatio ? 'contain' : 'fill';
    img.style.objectPosition = 'center';
    img.style.pointerEvents = 'none';
    img.style.userSelect = 'none';
    img.style.imageRendering = 'auto';

    layer.appendChild(img);
    images.set(key, {
      id: key,
      buffer: bufType,
      col: buf.cursorX,
      line: buf.baseY + buf.cursorY,
      widthCols,
      heightRows,
      preserveAspectRatio,
      el: img,
      objectUrl,
    });

    relayout();
    return true;
  });

  const disposables: IDisposable[] = [
    oscDisposable,
    term.onScroll(() => relayout()),
    term.onResize(() => relayout()),
    term.onWriteParsed(() => relayout()),
    term.buffer.onBufferChange((next) => {
      // Leaving alternate screen cleans up stale TUI images.
      if (next.type === 'normal') clear('alternate');
      relayout();
    }),
  ];

  return {
    clear,
    relayout,
    dispose: () => {
      for (const d of disposables) d.dispose();
      clear('all');
      layer.remove();
    },
  };
}
