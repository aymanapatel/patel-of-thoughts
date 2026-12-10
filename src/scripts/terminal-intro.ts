// Plays the typed "boot" intro for any `[data-terminal]` element that
// TerminalIntroGuard marked as pending. Steps run in DOM order:
//   data-step="print"    fast system output
//   data-step="command"  typed one character at a time ([data-type-text] child);
//                        a `data-typo` on that child is typed first, then
//                        backspaced to the shared prefix and corrected
//   data-step="output"   streamed in chunks ([data-type-text] child)
//   data-step="reveal"   children fade in one after another
// `data-anim-budget="<ms>"` on the terminal scales every delay so the whole
// intro finishes within that many milliseconds.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Browsers clamp chained timers to ~4ms and frames land every ~16ms, so very
// short ticks are merged into bigger chunks instead of being scheduled.
const MIN_TICK_MS = 16;

const START_DELAY = 250;
const TIMING = {
  print: { chars: 3, tick: 14, after: 180 },
  command: { before: 150, chars: 1, tick: 42, after: 180 },
  typoPause: 220,
  backspaceTick: 40,
  output: { chars: 16, tick: 16, after: 60 },
  reveal: { base: 140, perChild: 90 },
};

function storageKey(terminal: HTMLElement): string {
  return `terminal-intro-played:${terminal.dataset.terminal || 'default'}`;
}

function textOf(step: HTMLElement): HTMLElement {
  return step.querySelector<HTMLElement>('[data-type-text]') ?? step;
}

function sharedPrefixLength(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function estimate(steps: HTMLElement[]): number {
  let total = START_DELAY;
  for (const step of steps) {
    const target = textOf(step);
    const length = (target.textContent ?? '').length;
    const kind = step.dataset.step;
    if (kind === 'print') {
      total +=
        Math.ceil(length / TIMING.print.chars) * TIMING.print.tick +
        TIMING.print.after;
    } else if (kind === 'command') {
      const typo = target.dataset.typo;
      let keys = length;
      let extra = 0;
      if (typo) {
        const prefix = sharedPrefixLength(typo, target.textContent ?? '');
        keys = typo.length + (length - prefix);
        extra =
          TIMING.typoPause + (typo.length - prefix) * TIMING.backspaceTick;
      }
      total +=
        TIMING.command.before +
        keys * TIMING.command.tick +
        extra +
        TIMING.command.after;
    } else if (kind === 'output') {
      total +=
        Math.ceil(length / TIMING.output.chars) * TIMING.output.tick +
        TIMING.output.after;
    } else if (kind === 'reveal') {
      total +=
        TIMING.reveal.base + step.children.length * TIMING.reveal.perChild;
    }
  }
  return total;
}

function play(terminal: HTMLElement) {
  terminal.setAttribute('data-anim', 'running');

  const steps = Array.from(
    terminal.querySelectorAll<HTMLElement>('[data-step]'),
  );
  const typed: { target: HTMLElement; text: string }[] = [];
  let skipped = false;

  const budget = Number(terminal.dataset.animBudget) || 0;
  const scale = budget > 0 ? Math.min(1, budget / estimate(steps)) : 1;
  terminal.style.setProperty('--tt-scale', String(scale));
  const wait = (ms: number) => sleep(ms * scale);

  const finish = () => {
    if (terminal.getAttribute('data-anim') === null) return;
    skipped = true;
    typed.forEach(({ target, text }) => {
      target.textContent = text;
    });
    steps.forEach((step) => step.classList.add('is-shown'));
    terminal.removeAttribute('data-anim');
    terminal.style.removeProperty('--tt-scale');
    terminal.removeEventListener('click', finish);
    try {
      sessionStorage.setItem(storageKey(terminal), '1');
    } catch {
      // Storage can be unavailable in private modes; replaying is harmless.
    }
  };

  terminal.addEventListener('click', finish);

  // Splits the target into typed text, a caret, and the untyped remainder.
  const prepare = (target: HTMLElement) => {
    const text = target.textContent ?? '';
    typed.push({ target, text });
    const done = document.createElement('span');
    const caret = document.createElement('span');
    const rest = document.createElement('span');
    caret.className = 'tt-caret';
    caret.setAttribute('aria-hidden', 'true');
    rest.className = 'tt-rest';
    rest.textContent = text;
    target.replaceChildren(done, caret, rest);
    return { text, done, rest };
  };

  // Moves `done` from `from` to `to` characters of `source`, a chunk per tick.
  const advance = async (
    source: string,
    from: number,
    to: number,
    charsPerTick: number,
    tickMs: number,
    render: (shown: string) => void,
  ) => {
    let tick = tickMs * scale;
    let chars = charsPerTick;
    if (tick < MIN_TICK_MS) {
      chars = Math.ceil((chars * MIN_TICK_MS) / Math.max(tick, 0.1));
      tick = MIN_TICK_MS;
    }
    const step = from <= to ? chars : -chars;
    for (let i = from; from <= to ? i < to : i > to; ) {
      await sleep(tick);
      if (skipped) return false;
      i = from <= to ? Math.min(to, i + step) : Math.max(to, i + step);
      render(source.slice(0, i));
    }
    return !skipped;
  };

  const type = async (
    target: HTMLElement,
    charsPerTick: number,
    tickMs: number,
  ) => {
    const { text, done, rest } = prepare(target);
    const ok = await advance(
      text,
      0,
      text.length,
      charsPerTick,
      tickMs,
      (shown) => {
        done.textContent = shown;
        rest.textContent = text.slice(shown.length);
      },
    );
    if (ok) target.textContent = text;
  };

  const typeWithTypo = async (target: HTMLElement, typo: string) => {
    const { text, done, rest } = prepare(target);
    const prefix = sharedPrefixLength(typo, text);
    rest.textContent = '';
    const show = (shown: string) => {
      done.textContent = shown;
    };
    if (!(await advance(typo, 0, typo.length, 1, TIMING.command.tick, show)))
      return;
    await wait(TIMING.typoPause);
    if (skipped) return;
    if (
      !(await advance(typo, typo.length, prefix, 1, TIMING.backspaceTick, show))
    )
      return;
    const ok = await advance(
      text,
      prefix,
      text.length,
      1,
      TIMING.command.tick,
      show,
    );
    if (ok) target.textContent = text;
  };

  const run = async () => {
    await wait(START_DELAY);
    for (const step of steps) {
      if (skipped) return;
      step.classList.add('is-shown');
      const kind = step.dataset.step;
      const target = textOf(step);

      if (kind === 'print') {
        await type(target, TIMING.print.chars, TIMING.print.tick);
        await wait(TIMING.print.after);
      } else if (kind === 'command') {
        await wait(TIMING.command.before);
        const typo = target.dataset.typo;
        if (typo) await typeWithTypo(target, typo);
        else await type(target, TIMING.command.chars, TIMING.command.tick);
        await wait(TIMING.command.after);
      } else if (kind === 'output') {
        await type(target, TIMING.output.chars, TIMING.output.tick);
        await wait(TIMING.output.after);
      } else if (kind === 'reveal') {
        Array.from(step.children).forEach((child, i) => {
          (child as HTMLElement).style.setProperty('--i', String(i));
        });
        await wait(
          TIMING.reveal.base + step.children.length * TIMING.reveal.perChild,
        );
      }
    }
    finish();
  };

  run();
}

export function initTerminalIntros() {
  document
    .querySelectorAll<HTMLElement>('[data-terminal][data-anim="pending"]')
    .forEach((terminal) => play(terminal));
}
