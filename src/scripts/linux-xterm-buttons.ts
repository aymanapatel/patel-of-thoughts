// Scroll-safe inline clickable button overlay for xterm.js (OSC 1338).
// Lets shell commands like `open /socials` and `open /portfolio` emit styled
// terminal buttons that stay single-click clickable with hover highlight and
// pointer cursor even as the terminal scrolls — without capturing mouse events
// or interfering with normal typing, scrolling, or text selection.
import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';

interface InlineButton {
  id: string;
  url: string;
  col: number;
  width: number;
  marker: IMarker;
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

/** Formats an OSC 1338 marker sequence directly preceding a button's ANSI text. */
export function oscInlineButton(
  id: string,
  url: string,
  width: number,
): string {
  return `\x1b]1338;Btn=id=${encodeURIComponent(id)};w=${width};url=${encodeURIComponent(url)}\x07`;
}

export function attachXtermInlineButtons(
  term: Terminal,
  onActivate: (url: string, id: string) => void,
): IDisposable {
  const screenEl = term.element?.querySelector<HTMLElement>('.xterm-screen');
  const buttons: InlineButton[] = [];

  const hoverBox = document.createElement('div');
  hoverBox.className = 'xterm-inline-btn-hover';
  hoverBox.style.position = 'absolute';
  hoverBox.style.pointerEvents = 'none';
  hoverBox.style.display = 'none';
  hoverBox.style.zIndex = '7';
  hoverBox.style.borderRadius = '3px';
  hoverBox.style.boxShadow = 'inset 0 0 0 1px rgba(179, 206, 255, 0.9)';
  hoverBox.style.background = 'rgba(131, 170, 255, 0.16)';
  hoverBox.style.transition = 'opacity 100ms ease';

  if (screenEl) {
    if (getComputedStyle(screenEl).position === 'static') {
      screenEl.style.position = 'relative';
    }
    screenEl.appendChild(hoverBox);
  }

  const prune = () => {
    for (let i = buttons.length - 1; i >= 0; i--) {
      if (buttons[i].marker.isDisposed || buttons[i].marker.line < 0) {
        buttons.splice(i, 1);
      }
    }
  };

  const cellMetrics = () => {
    if (!screenEl || term.cols <= 0 || term.rows <= 0) {
      return { left: 0, top: 0, cellW: 8, cellH: 16 };
    }
    const rect = screenEl.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      cellW: rect.width / term.cols,
      cellH: rect.height / term.rows,
    };
  };

  const hitTest = (clientX: number, clientY: number): InlineButton | null => {
    if (term.buffer.active.type !== 'normal') return null;
    const { left, top, cellW, cellH } = cellMetrics();
    if (cellW <= 0 || cellH <= 0) return null;
    const col = Math.floor((clientX - left) / cellW);
    const row = Math.floor((clientY - top) / cellH);
    if (col < 0 || col >= term.cols || row < 0 || row >= term.rows) return null;
    const absLine = term.buffer.active.viewportY + row;

    prune();
    for (let i = buttons.length - 1; i >= 0; i--) {
      const b = buttons[i];
      if (b.marker.line === absLine && col >= b.col && col < b.col + b.width) {
        return b;
      }
    }
    return null;
  };

  let hovered: InlineButton | null = null;
  let pressed: { btn: InlineButton; x: number; y: number } | null = null;

  const paintHover = (btn: InlineButton | null) => {
    if (!screenEl) return;
    if (!btn || btn.marker.isDisposed || term.buffer.active.type !== 'normal') {
      hoverBox.style.display = 'none';
      screenEl.style.cursor = '';
      return;
    }
    const relRow = btn.marker.line - term.buffer.active.viewportY;
    if (relRow < 0 || relRow >= term.rows) {
      hoverBox.style.display = 'none';
      screenEl.style.cursor = '';
      return;
    }
    const { cellW, cellH } = cellMetrics();
    hoverBox.style.display = 'block';
    hoverBox.style.left = `${Math.round(btn.col * cellW)}px`;
    hoverBox.style.top = `${Math.round(relRow * cellH)}px`;
    hoverBox.style.width = `${Math.round(btn.width * cellW)}px`;
    hoverBox.style.height = `${Math.round(cellH)}px`;
    screenEl.style.cursor = 'pointer';
  };

  const onMouseMove = (e: MouseEvent) => {
    const hit = hitTest(e.clientX, e.clientY);
    if (hit !== hovered) {
      hovered = hit;
      paintHover(hit);
    }
  };

  const onMouseLeave = () => {
    hovered = null;
    pressed = null;
    paintHover(null);
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const hit = hitTest(e.clientX, e.clientY);
    pressed = hit ? { btn: hit, x: e.clientX, y: e.clientY } : null;
  };

  const onMouseUp = (e: MouseEvent) => {
    if (e.button !== 0 || !pressed) {
      pressed = null;
      return;
    }
    const moved = Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y);
    const hit = hitTest(e.clientX, e.clientY);
    const target = moved < 6 && hit === pressed.btn ? hit : null;
    pressed = null;
    if (target) {
      onActivate(target.url, target.id);
    }
  };

  screenEl?.addEventListener('mousemove', onMouseMove);
  screenEl?.addEventListener('mouseleave', onMouseLeave);
  screenEl?.addEventListener('mousedown', onMouseDown);
  screenEl?.addEventListener('mouseup', onMouseUp);

  const oscDisposable = term.parser.registerOscHandler(1338, (data) => {
    if (data === 'Clear') {
      for (const b of buttons) b.marker.dispose();
      buttons.length = 0;
      hovered = null;
      paintHover(null);
      return true;
    }
    if (!data.startsWith('Btn=')) return false;
    const params = parseParams(data.slice('Btn='.length));
    const url = params.url ? decodeURIComponent(params.url) : '';
    const id = params.id ? decodeURIComponent(params.id) : '';
    const width = Number.parseInt(params.w ?? '0', 10);
    if (!url || width <= 0) return true;

    const marker = term.registerMarker(0);
    if (!marker) return true;
    const col = term.buffer.active.cursorX;
    prune();
    buttons.push({ id, url, col, width, marker });
    return true;
  });

  const scrollDisposable = term.onScroll(() => paintHover(hovered));
  const resizeDisposable = term.onResize(() => paintHover(hovered));

  return {
    dispose: () => {
      screenEl?.removeEventListener('mousemove', onMouseMove);
      screenEl?.removeEventListener('mouseleave', onMouseLeave);
      screenEl?.removeEventListener('mousedown', onMouseDown);
      screenEl?.removeEventListener('mouseup', onMouseUp);
      if (screenEl) screenEl.style.cursor = '';
      hoverBox.remove();
      for (const b of buttons) b.marker.dispose();
      buttons.length = 0;
      oscDisposable.dispose();
      scrollDisposable.dispose();
      resizeDisposable.dispose();
    },
  };
}
