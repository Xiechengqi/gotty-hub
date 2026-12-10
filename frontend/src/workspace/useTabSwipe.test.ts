import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {bindTabSwipe} from './useTabSwipe';
import {emptyView, type Workspace} from './state';

let root: HTMLElement, host: HTMLElement, screen: HTMLElement, tabs: HTMLElement;
let stop: () => void, now: number, enabled: boolean, workspace: Workspace;
const select = vi.fn(), terminalWheel = vi.fn();
beforeEach(() => {
  now = 0; enabled = true; select.mockClear(); terminalWheel.mockClear();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  workspace = {units: ['a','b','c'].map(id => ({id})), view: {...emptyView(), active: 'a'}};
  root = document.createElement('main');
  root.innerHTML = '<div class="session-tabs-scroll"><button>tab</button></div><div class="terminal-slot"><div class="xterm-host" style="overflow-x:auto"><div class="xterm-screen"></div></div></div>';
  document.body.append(root);
  host = root.querySelector('.xterm-host')!; screen = root.querySelector('.xterm-screen')!; tabs = root.querySelector('.session-tabs-scroll')!;
  screen.addEventListener('wheel', event => {terminalWheel(); event.stopPropagation();});
  stop = bindTabSwipe(root, () => ({account: 'user', enabled, workspace, expandedSplits: true}), select);
});
afterEach(() => {stop(); root.remove(); document.body.replaceChildren(); vi.restoreAllMocks();});
function wheel(x: number, y = 0, target: Element = screen, extra: WheelEventInit = {}) {
  now += 16;
  const event = new WheelEvent('wheel', {bubbles: true, cancelable: true, deltaX: x, deltaY: y, ...extra});
  target.dispatchEvent(event); return event;
}
function touchPoint(x: number, y: number, target: Element, identifier = 1): Touch {
  return {identifier, clientX: x, clientY: y, target, pageX: x, pageY: y, screenX: x, screenY: y,
    force: 1, radiusX: 1, radiusY: 1, rotationAngle: 0};
}
function touchEvent(type: string, x: number, y = 200, target: Element = screen, extra: TouchEventInit = {}) {
  now += 16;
  const point = touchPoint(x, y, target);
  const event = new TouchEvent(type, {bubbles: true, cancelable: true,
    touches: type === 'touchend' || type === 'touchcancel' ? [] : [point], changedTouches: [point], ...extra});
  target.dispatchEvent(event); return event;
}

it('captures horizontal events before xterm, and passes vertical events through unchanged', () => {
  expect(wheel(30, 2).defaultPrevented).toBe(true);
  expect(wheel(60, 2).defaultPrevented).toBe(true);
  expect(select).toHaveBeenCalledExactlyOnceWith('b'); expect(terminalWheel).not.toHaveBeenCalled();
  workspace = {...workspace, view: {...workspace.view, active: 'b'}};
  wheel(160); expect(select).toHaveBeenCalledTimes(1); expect(terminalWheel).not.toHaveBeenCalled();
  now += 300; expect(wheel(2, 120).defaultPrevented).toBe(false);
  expect(terminalWheel).toHaveBeenCalledOnce();
});

it('preserves horizontal terminal scrolling for the entire burst, including at its boundary', () => {
  Object.defineProperties(host, {scrollWidth: {value: 1200}, clientWidth: {value: 500}});
  expect(wheel(200).defaultPrevented).toBe(false);
  host.scrollLeft = 700; wheel(200);
  expect(select).not.toHaveBeenCalled(); expect(terminalWheel).toHaveBeenCalledTimes(2);
  now += 300; expect(wheel(100, 0, tabs).defaultPrevented).toBe(true);
  expect(select).toHaveBeenCalledExactlyOnceWith('b');
});

it('normalizes line and page deltas and consumes the edge without wrapping', () => {
  wheel(5, 0, tabs, {deltaMode: 1}); expect(select).toHaveBeenCalledExactlyOnceWith('b');
  now += 300; workspace = {...workspace, view: {...workspace.view, active: 'c'}};
  expect(wheel(1, 0, tabs, {deltaMode: 2}).defaultPrevented).toBe(true);
  expect(select).toHaveBeenCalledTimes(1);
});

it('preserves modifiers, disabled settings and events the browser cannot cancel', () => {
  for (const extra of [{ctrlKey: true}, {metaKey: true}, {shiftKey: true}, {altKey: true}, {cancelable: false}]) {
    now += 300; expect(wheel(200, 0, screen, extra).defaultPrevented).toBe(false);
  }
  now += 300; enabled = false; expect(wheel(200).defaultPrevented).toBe(false);
  expect(select).not.toHaveBeenCalled();
});

it('pauses for dialogs and input composition, without resuming halfway through their burst', () => {
  const dialog = document.createElement('div'); dialog.setAttribute('role', 'dialog'); document.body.append(dialog);
  expect(wheel(200).defaultPrevented).toBe(false); dialog.remove(); wheel(200);
  expect(select).not.toHaveBeenCalled();
  now += 300; screen.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true}));
  wheel(200); screen.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true})); wheel(200);
  expect(select).not.toHaveBeenCalled();
  now += 300; wheel(90); expect(select).toHaveBeenCalledOnce();
});

it('does not switch while dragging a tab, file or held selection', () => {
  for (const markup of ['<div data-dragging="true"></div>', '<div class="terminal-drop-overlay"></div>']) {
    now += 300; const blocker = document.createElement('div'); blocker.innerHTML = markup; root.append(blocker);
    wheel(200); blocker.remove(); expect(select).not.toHaveBeenCalled();
  }
  now += 300; wheel(200, 0, screen, {buttons: 1}); expect(select).not.toHaveBeenCalled();
  now += 300; screen.dispatchEvent(new Event('dragenter', {bubbles: true})); wheel(200);
  screen.dispatchEvent(new Event('drop', {bubbles: true})); expect(select).not.toHaveBeenCalled();
});

it('cancels on changed order, deleted instance or window blur without sending the tail to xterm', () => {
  wheel(30); workspace = {...workspace, units: ['a','c','b'].map(id => ({id}))}; wheel(70);
  expect(select).not.toHaveBeenCalled();
  now += 300; wheel(30); workspace = {...workspace, units: [{id:'a'},{id:'c'}]}; wheel(70);
  expect(select).not.toHaveBeenCalled();
  now += 300; wheel(30); window.dispatchEvent(new Event('blur')); wheel(70);
  expect(select).not.toHaveBeenCalled(); expect(terminalWheel).not.toHaveBeenCalled();
});

it('drains a claimed burst even if switching is disabled before the threshold', () => {
  wheel(30); enabled = false;
  expect(wheel(100).defaultPrevented).toBe(true);
  expect(select).not.toHaveBeenCalled(); expect(terminalWheel).not.toHaveBeenCalled();
  now += 300; expect(wheel(100).defaultPrevented).toBe(false);
});

it('ignores Safari pinch gestures and removes the listener on disposal', () => {
  screen.dispatchEvent(new Event('gesturestart', {bubbles: true}));
  expect(wheel(200).defaultPrevented).toBe(false);
  screen.dispatchEvent(new Event('gestureend', {bubbles: true}));
  now += 300; stop(); expect(wheel(200).defaultPrevented).toBe(false); expect(select).not.toHaveBeenCalled();
});

it('commits touchscreen navigation only on lift, suppresses terminal moves, and repeats immediately', () => {
  const move = vi.fn(); screen.addEventListener('touchmove', move);
  touchEvent('touchstart', 300);
  expect(touchEvent('touchmove', 275).defaultPrevented).toBe(true);
  touchEvent('touchmove', 180); expect(select).not.toHaveBeenCalled();
  expect(touchEvent('touchend', 180).defaultPrevented).toBe(true);
  expect(select).toHaveBeenCalledExactlyOnceWith('b'); expect(move).not.toHaveBeenCalled();
  workspace = {...workspace, view: {...workspace.view, active: 'b'}};
  touchEvent('touchstart', 100); touchEvent('touchmove', 200); touchEvent('touchend', 200);
  expect(select).toHaveBeenLastCalledWith('a'); expect(select).toHaveBeenCalledTimes(2);
});

it('keeps native vertical scrolling, horizontal content overflow, taps and long presses', () => {
  touchEvent('touchstart', 300);
  expect(touchEvent('touchmove', 300, 100).defaultPrevented).toBe(false);
  touchEvent('touchend', 300, 100);
  touchEvent('touchstart', 300); expect(touchEvent('touchend', 300).defaultPrevented).toBe(false);
  touchEvent('touchstart', 300); now += 260;
  expect(touchEvent('touchmove', 100).defaultPrevented).toBe(false); touchEvent('touchend', 100);
  Object.defineProperties(host, {scrollWidth: {value: 1200}, clientWidth: {value: 500}});
  touchEvent('touchstart', 300); expect(touchEvent('touchmove', 100).defaultPrevented).toBe(false);
  touchEvent('touchend', 100); expect(select).not.toHaveBeenCalled();
});

it('leaves tab-row touches to tapping, native strip scrolling and long-press sorting', () => {
  const button = tabs.querySelector('button')!;
  touchEvent('touchstart', 300, 16, button);
  expect(touchEvent('touchmove', 100, 16, button).defaultPrevented).toBe(false);
  expect(touchEvent('touchend', 100, 16, button).defaultPrevented).toBe(false);
  expect(select).not.toHaveBeenCalled();
});

it('does not switch for a pinch, cancellation, disabled setting or an invalidated touch', () => {
  const second = touchPoint(200, 200, screen, 2);
  touchEvent('touchstart', 300); touchEvent('touchmove', 270);
  touchEvent('touchstart', 300, 200, screen, {touches: [second, second]});
  expect(touchEvent('touchmove', 100).defaultPrevented).toBe(false); touchEvent('touchend', 100);
  touchEvent('touchstart', 300); touchEvent('touchmove', 180); touchEvent('touchcancel', 180); touchEvent('touchend', 180);
  touchEvent('touchstart', 300); touchEvent('touchmove', 180); window.dispatchEvent(new Event('blur')); touchEvent('touchend', 180);
  touchEvent('touchstart', 300); touchEvent('touchmove', 180); workspace = {...workspace, units: ['a','c','b'].map(id => ({id}))}; touchEvent('touchend', 180);
  enabled = false; touchEvent('touchstart', 300); touchEvent('touchmove', 180); touchEvent('touchend', 180);
  expect(select).not.toHaveBeenCalled();
});

it('keeps existing selection, modal controls and terminal buttons out of touch navigation', () => {
  const selection = document.createElement('div'); selection.className = 'xterm-selection'; selection.innerHTML = '<div></div>'; host.append(selection);
  touchEvent('touchstart', 300); touchEvent('touchmove', 100); touchEvent('touchend', 100); selection.remove();
  const dialog = document.createElement('div'); dialog.setAttribute('role', 'dialog'); document.body.append(dialog);
  touchEvent('touchstart', 300); touchEvent('touchmove', 100); touchEvent('touchend', 100); dialog.remove();
  const button = document.createElement('button'); host.append(button);
  touchEvent('touchstart', 300, 200, button); touchEvent('touchmove', 100, 200, button); touchEvent('touchend', 100, 200, button);
  expect(select).not.toHaveBeenCalled();
  stop(); touchEvent('touchstart', 300); touchEvent('touchmove', 100); touchEvent('touchend', 100);
  expect(select).not.toHaveBeenCalled();
});

it('remembers a menu at pointer-down even when the outside press dismisses it before touch-start', () => {
  const dialog = document.createElement('div'); dialog.setAttribute('role', 'dialog'); document.body.append(dialog);
  const dismiss = () => dialog.remove(); document.addEventListener('pointerdown', dismiss, {capture: true, once: true});
  const down = new Event('pointerdown', {bubbles: true}); Object.assign(down, {pointerType: 'touch', pointerId: 1}); screen.dispatchEvent(down);
  expect(dialog.isConnected).toBe(false);
  touchEvent('touchstart', 300); expect(touchEvent('touchmove', 100).defaultPrevented).toBe(false); touchEvent('touchend', 100);
  expect(select).not.toHaveBeenCalled();
});
