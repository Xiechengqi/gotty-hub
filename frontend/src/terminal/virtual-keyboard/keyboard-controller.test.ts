import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createTerminalKeyboard, type KeyboardTarget, type TerminalKeyboard} from './keyboard-controller';
import {computeOverlapShift} from './keyboard-geometry';
import type {PinyinState} from './pinyin-client';

// jsdom lacks ResizeObserver; the controller only needs notification callbacks.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

function dispatchPointer(target: EventTarget, type: string, pointerId = 1) {
  const event = new MouseEvent(type, {bubbles: true, cancelable: true});
  Object.defineProperty(event, 'pointerId', {value: pointerId});
  Object.defineProperty(event, 'isPrimary', {value: true});
  target.dispatchEvent(event);
}
function tap(el: Element, pointerId = 1) {
  dispatchPointer(el, 'pointerdown', pointerId);
  dispatchPointer(window, 'pointerup', pointerId);
}
function key(kb: TerminalKeyboard, label: string): HTMLElement {
  const found = [...kb.element.querySelectorAll<HTMLElement>('.hub-vkbd-key')].find(el => el.textContent === label || el.getAttribute('aria-label') === label);
  if (!found) throw Error(`key not rendered: ${label}`);
  return found;
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function fakeClient(script: {
  input?: (text: string) => PinyinState | null;
  pick?: (index: number) => PinyinState | null;
  ready?: boolean;
}) {
  const calls: {input: string[]; pick: number[]; syncInput: string[]; clear: number} = {input: [], pick: [], syncInput: [], clear: 0};
  const latency: {input?: Promise<void>} = {};
  return {
    calls,
    latency,
    ready: () => script.ready === false ? Promise.reject(Error('engine missing')) : Promise.resolve(),
    input: (text: string) => {
      calls.input.push(text);
      const run = () => script.input ? script.input(text) : {candidates: [{text: `候选${text}`}], preeditBody: text, highlightedIndex: 0};
      return latency.input ? latency.input.then(run) : Promise.resolve(run());
    },
    syncInput: (text: string) => {
      calls.syncInput.push(text);
      return Promise.resolve({candidates: [{text: `候选${text}`}], preeditBody: text, highlightedIndex: 0});
    },
    pick: (index: number) => {
      calls.pick.push(index);
      return Promise.resolve(script.pick ? script.pick(index) : {committed: '字', candidates: []});
    },
    clear: () => {calls.clear++; return Promise.resolve();},
    destroy: () => {},
  };
}

function setup({writable = true, zh = false, script = {}, appCursor = false}: {
  writable?: boolean; zh?: boolean; appCursor?: boolean;
  script?: Parameters<typeof fakeClient>[0];
} = {}) {
  const sent: string[] = [];
  const target: KeyboardTarget & {writable: () => boolean} = {
    send: data => sent.push(data),
    applicationCursorKeys: () => appCursor,
    writable: () => writable,
  };
  const client = fakeClient(script);
  const kb = createTerminalKeyboard({
    getTarget: () => target,
    locale: () => zh ? 'zh' : 'en',
    createClient: () => client as never,
  });
  document.body.appendChild(kb.element);
  kb.open();
  return {kb, sent, target, client};
}

let keyboards: TerminalKeyboard[] = [];
beforeEach(() => {document.body.innerHTML = '';});
afterEach(() => {
  for (const kb of keyboards) kb.destroy();
  keyboards = [];
});
function track(kb: TerminalKeyboard): TerminalKeyboard {keyboards.push(kb); return kb;}

it('computeOverlapShift measures occlusion without exceeding the pane', () => {
  const host = {top: 0, bottom: 600, left: 0, right: 400, height: 600};
  expect(computeOverlapShift(host, {top: 500, bottom: 800, left: 0, right: 400, height: 300})).toBe(100);
  expect(computeOverlapShift(host, {top: 700, bottom: 900, left: 0, right: 400, height: 200})).toBe(0);
  expect(computeOverlapShift(host, {top: 500, bottom: 800, left: 500, right: 900, height: 300})).toBe(0);
  expect(computeOverlapShift(host, null)).toBe(0);
  expect(computeOverlapShift(null, {top: 0, bottom: 1, left: 0, right: 1, height: 1})).toBe(0);
  // A keyboard covering almost the whole pane still leaves 48px visible.
  expect(computeOverlapShift(host, {top: 10, bottom: 800, left: 0, right: 400, height: 790})).toBe(552);
  // Horizontal partial overlap still counts.
  expect(computeOverlapShift(host, {top: 550, bottom: 800, left: 200, right: 600, height: 250})).toBe(50);
});

it('english mode encodes printable keys as themselves', () => {
  const {kb, sent} = setup();
  track(kb);
  kb.setMode('en');
  tap(key(kb, 'q'));
  tap(key(kb, 'w'));
  expect(sent).toEqual(['q', 'w']);
});

it('shift cycles one-shot, locked, off and uppercases letters', () => {
  const {kb, sent} = setup();
  track(kb);
  kb.setMode('en');
  const shift = () => key(kb, '⇧');
  expect(shift().classList.contains('armed')).toBe(false);
  tap(shift());
  expect(shift().classList.contains('armed')).toBe(true);
  // Rows re-render with uppercase letters while armed.
  tap(key(kb, 'A'));
  expect(sent).toEqual(['A']);
  expect(shift().classList.contains('armed')).toBe(false);
  // Double tap locks: modifier survives two uses.
  tap(shift()); tap(shift());
  expect(key(kb, '⇧').classList.contains('toggled')).toBe(true);
  tap(key(kb, 'A')); tap(key(kb, 'B'));
  expect(sent).toEqual(['A', 'A', 'B']);
  expect(key(kb, '⇧').classList.contains('toggled')).toBe(true);
  tap(key(kb, '⇧'));
  expect(key(kb, '⇧').classList.contains('toggled')).toBe(false);
});

it('ctrl combines with letters into control bytes and alt prefixes escape', () => {
  const {kb, sent} = setup();
  track(kb);
  kb.setMode('en');
  tap(key(kb, 'Ctrl'));
  tap(key(kb, 'c'));
  expect(sent).toEqual(['\x03']);
  // One-shot disarmed after use.
  tap(key(kb, 'c'));
  expect(sent).toEqual(['\x03', 'c']);
  tap(key(kb, 'Alt'));
  tap(key(kb, 'a'));
  expect(sent[2]).toBe('\x1ba');
  tap(key(kb, 'Alt'));
  tap(key(kb, '⌫'));
  expect(sent[3]).toBe('\x1b\x7f');
});

it('locked ctrl persists across multiple keys', () => {
  const {kb, sent} = setup();
  track(kb);
  kb.setMode('en');
  tap(key(kb, 'Ctrl')); tap(key(kb, 'Ctrl'));
  tap(key(kb, 'c')); tap(key(kb, 'd'));
  expect(sent).toEqual(['\x03', '\x04']);
});

it('arrows encode CSI normally and SS3 in application cursor mode', () => {
  const normal = setup();
  track(normal.kb);
  normal.kb.setMode('en');
  tap(key(normal.kb, '↑'));
  expect(normal.sent).toEqual(['\x1b[A']);
  const app = setup({appCursor: true});
  track(app.kb);
  app.kb.setMode('en');
  tap(key(app.kb, '↑'));
  tap(key(app.kb, '←'));
  expect(app.sent).toEqual(['\x1bOA', '\x1bOD']);
});

it('special keys escape/tab/enter/space emit terminal bytes', () => {
  const {kb, sent} = setup();
  track(kb);
  kb.setMode('en');
  tap(key(kb, 'Esc'));
  tap(key(kb, 'Tab'));
  tap(key(kb, '↵'));
  tap(key(kb, 'space'));
  expect(sent).toEqual(['\x1b', '\t', '\r', ' ']);
});

it('numeric and symbol layouts switch and return', () => {
  const {kb, sent} = setup();
  track(kb);
  kb.setMode('en');
  tap(key(kb, '123'));
  tap(key(kb, '7'));
  expect(sent).toEqual(['7']);
  expect([...kb.element.querySelectorAll('.hub-vkbd-key')].some(el => el.textContent === '#+=')).toBe(true);
  tap(key(kb, '#+='));
  expect([...kb.element.querySelectorAll('.hub-vkbd-key')].some(el => el.textContent === 'PgUp')).toBe(true);
  tap(key(kb, 'PgUp'));
  expect(sent[1]).toBe('\x1b[5~');
  // Symbols layout numbers control returns to numeric, numeric ABC returns to letters.
  tap(key(kb, '123'));
  expect([...kb.element.querySelectorAll('.hub-vkbd-key')].some(el => el.textContent === '7')).toBe(true);
  // Numeric layout offers ABC, which returns straight to the letter layout.
  tap(key(kb, 'ABC'));
  expect([...kb.element.querySelectorAll('.hub-vkbd-key')].some(el => el.textContent === 'q')).toBe(true);
});

it('unwritable target blocks all bytes and shows the status', () => {
  const {kb, sent} = setup({writable: false});
  track(kb);
  kb.setMode('en');
  tap(key(kb, 'q'));
  tap(key(kb, '↵'));
  expect(sent).toEqual([]);
  expect(kb.element.querySelector('.hub-vkbd-status')?.textContent).toBeTruthy();
});

it('zh mode composes letters instead of sending bytes', async () => {
  const {kb, sent, client} = setup();
  track(kb);
  kb.setMode('zh');
  tap(key(kb, 'n'));
  tap(key(kb, 'i'));
  await flush();
  expect(sent).toEqual([]);
  // The engine re-syncs the in-progress composition once loading finishes, so
  // the exact call count varies; the final input always reflects the full text.
  expect(client.calls.input.at(-1)).toBe('ni');
  expect(kb.element.querySelector('.hub-vkbd-preedit')?.textContent).toBe('ni');
});

it('zh backspace trims composition before emitting a real backspace', async () => {
  const {kb, sent, client} = setup();
  track(kb);
  kb.setMode('zh');
  tap(key(kb, 'n'));
  tap(key(kb, 'i'));
  await flush();
  tap(key(kb, '⌫'));
  await flush();
  expect(client.calls.input.at(-1)).toBe('n');
  expect(sent).toEqual([]);
  tap(key(kb, '⌫'));
  await flush();
  tap(key(kb, '⌫'));
  expect(sent).toEqual(['\x7f']);
});

it('candidate selection commits text and resynchronizes remaining pinyin', async () => {
  const {kb, sent, client} = setup({
    script: {
      input: text => ({candidates: [{text: '你'}], preeditBody: text, highlightedIndex: 0}),
      pick: () => ({committed: '你', preeditBody: 'hao', candidates: [{text: '好'}]}),
    },
  });
  track(kb);
  kb.setMode('zh');
  for (const letter of 'nihao') tap(key(kb, letter));
  await flush();
  const candidate = kb.element.querySelector<HTMLElement>('.hub-vkbd-candidate');
  expect(candidate?.textContent).toContain('你');
  dispatchPointer(candidate!, 'pointerdown');
  await flush();
  await flush();
  expect(sent).toEqual(['你']);
  expect(client.calls.syncInput).toEqual(['hao']);
  expect(kb.element.querySelector('.hub-vkbd-preedit')?.textContent).toBe('hao');
});

it('enter with composition picks the highlighted candidate instead of sending return', async () => {
  const {kb, sent, client} = setup({script: {pick: () => ({committed: '好', candidates: []})}});
  track(kb);
  kb.setMode('zh');
  tap(key(kb, 'h'));
  await flush();
  tap(key(kb, '↵'));
  await flush();
  await flush();
  expect(client.calls.pick).toEqual([0]);
  expect(sent).toEqual(['好']);
});

it('escape cancels composition without sending bytes', async () => {
  const {kb, sent, client} = setup();
  track(kb);
  kb.setMode('zh');
  tap(key(kb, 'n'));
  await flush();
  const before = client.calls.clear;
  tap(key(kb, 'Esc'));
  await flush();
  expect(sent).toEqual([]);
  expect(kb.element.querySelector('.hub-vkbd-preedit')?.textContent).toBe('');
  expect(client.calls.clear).toBeGreaterThan(before);
  // Composition gone: next escape is a real escape byte.
  tap(key(kb, 'Esc'));
  expect(sent).toEqual(['\x1b']);
});

it('stale async engine results are dropped after cancellation', async () => {
  const {kb, client} = setup();
  track(kb);
  kb.setMode('zh');
  let releaseInput!: () => void;
  client.latency.input = new Promise(resolve => {releaseInput = resolve as () => void;});
  tap(key(kb, 'n'));
  await flush();
  // Cancel while the input call is in flight, then let it resolve late.
  kb.cancelComposition();
  releaseInput();
  await flush();
  await flush();
  expect(kb.element.querySelector('.hub-vkbd-preedit')?.textContent).toBe('');
  expect(kb.element.querySelector('.hub-vkbd-candidate')).toBeNull();
});

it('cancelComposition clears in-flight pinyin when the target switches', async () => {
  const {kb, client} = setup();
  track(kb);
  kb.setMode('zh');
  tap(key(kb, 'n'));
  await flush();
  expect(kb.composition()).toBe('n');
  kb.cancelComposition();
  expect(kb.composition()).toBe('');
  expect(client.calls.clear).toBeGreaterThan(0);
});

it('repeat keys stop on window pointerup even after re-render destroys the button', () => {
  vi.useFakeTimers();
  try {
    const {kb, sent} = setup();
    track(kb);
    kb.setMode('en');
    const backspace = key(kb, '⌫');
    dispatchPointer(backspace, 'pointerdown', 7);
    expect(sent).toEqual(['\x7f']);
    vi.advanceTimersByTime(430 + 58 * 3 + 10);
    const repeats = sent.length;
    expect(repeats).toBeGreaterThan(3);
    // Modifier-free re-render: force one by arming+using shift path is complex;
    // the release listener is window-level regardless of the button's fate.
    backspace.remove();
    dispatchPointer(window, 'pointerup', 7);
    vi.advanceTimersByTime(500);
    expect(sent.length).toBe(repeats);
  } finally {
    vi.useRealTimers();
  }
});

it('close clears composition and hides the panel', async () => {
  const {kb} = setup();
  track(kb);
  kb.setMode('zh');
  tap(key(kb, 'n'));
  await flush();
  expect(kb.composition()).toBe('n');
  kb.close('manual');
  expect(kb.composition()).toBe('');
  expect(kb.element.hidden).toBe(true);
  expect(kb.isOpen()).toBe(false);
});

it('visibility callbacks fire with reasons', () => {
  const events: (boolean | string | undefined)[] = [];
  const kb = createTerminalKeyboard({
    getTarget: () => null,
    createClient: () => fakeClient({}) as never,
    onVisibilityChange: (open, reason) => events.push(open, reason),
  });
  track(kb);
  document.body.appendChild(kb.element);
  kb.open();
  kb.close('manual');
  expect(events).toEqual([true, undefined, false, 'manual']);
});

it('no target at all disables output but keeps the keyboard usable', () => {
  const kb = createTerminalKeyboard({getTarget: () => null, createClient: () => fakeClient({}) as never});
  track(kb);
  document.body.appendChild(kb.element);
  kb.open();
  kb.setMode('en');
  tap(key(kb, 'q'));
  expect(kb.element.querySelector('.hub-vkbd-status')?.textContent).toBeTruthy();
});

it('routes input to whichever terminal the target getter currently returns', () => {
  const a: string[] = [], b: string[] = [];
  let active: 'a' | 'b' = 'a';
  const make = (sink: string[]) => ({send: (data: string) => sink.push(data), applicationCursorKeys: () => false, writable: () => true});
  const targets = {a: make(a), b: make(b)};
  const kb = createTerminalKeyboard({getTarget: () => targets[active], createClient: () => fakeClient({}) as never});
  track(kb);
  document.body.appendChild(kb.element);
  kb.open();
  kb.setMode('en');
  tap(key(kb, 'q'));
  active = 'b';
  tap(key(kb, 'w'));
  expect(a).toEqual(['q']);
  expect(b).toEqual(['w']);
});

it('losing writability mid-session blocks input without closing the keyboard', () => {
  const sent: string[] = [];
  let writable = true;
  const kb = createTerminalKeyboard({
    getTarget: () => ({send: (data: string) => sent.push(data), applicationCursorKeys: () => false, writable: () => writable}),
    createClient: () => fakeClient({}) as never,
  });
  track(kb);
  document.body.appendChild(kb.element);
  kb.open();
  kb.setMode('en');
  tap(key(kb, 'q'));
  writable = false;
  kb.refreshContext();
  tap(key(kb, 'w'));
  expect(sent).toEqual(['q']);
  expect(kb.isOpen()).toBe(true);
});
