// Application-owned virtual keyboard for touch terminals. The panel never
// focuses an editable element, so the system keyboard stays closed and the
// terminal grid never resizes while typing. Keys emit byte sequences through
// the same encodeChar/encodeSpecial rules a hardware keyboard would produce,
// and Chinese input composes through the lazy RIME pinyin engine.
//
// This is a framework-free controller rather than React rendering because key
// presses are high-frequency pointer interactions with repeat timers, drag
// geometry and asynchronous composition state that must survive React render
// cycles untouched; the React wrapper only controls mount and visibility.
import {encodeChar, encodeSpecial, type Modifiers} from '@gotty/terminal-core/key-encoder';
import {createPinyinClient, type PinyinClient, type PinyinState} from './pinyin-client';

export interface KeyboardTarget {
  send(data: string): void;
  applicationCursorKeys(): boolean;
  writable(): boolean;
}
// Terminals additionally expose their scroll host so the application-level
// geometry pass can slide content out from behind the keyboard. The applied
// shift round-trips here so occlusion math always uses untransformed rects.
export interface TerminalKeyboardTarget extends KeyboardTarget {
  host(): HTMLElement | null;
  keyboardShift(): number;
  setKeyboardShift(pixels: number): void;
}
export interface KeyboardLayout {x: number; y: number; width: number; keyHeight?: number}
export type KeyboardSize = 'compact' | 'standard';
export type KeyboardMode = 'en' | 'zh' | 'num' | 'symbol';

const TEXT = {
  zh: {
    close: '关闭键盘', loading: '中文引擎加载中…',
    engineError: '中文引擎不可用', noTarget: '当前终端不可输入',
    drag: '拖动键盘', resize: '调整键盘大小', pin: '固定显示', unpin: '取消固定',
    collapseKeyboard: '折叠键盘', expandKeyboard: '展开键盘',
    zh: '中', en: 'EN', space: '空格', enter: '回车', numbers: '123', letters: 'ABC', group: '终端虚拟键盘',
  },
  en: {
    close: 'Close keyboard', loading: 'Loading Chinese engine…',
    engineError: 'Chinese engine unavailable', noTarget: 'Terminal is not writable',
    drag: 'Drag keyboard', resize: 'Resize keyboard', pin: 'Keep visible', unpin: 'Do not keep visible',
    collapseKeyboard: 'Collapse keyboard', expandKeyboard: 'Expand keyboard',
    zh: '中', en: 'EN', space: 'space', enter: 'enter', numbers: '123', letters: 'ABC', group: 'Terminal virtual keyboard',
  },
};
export type KeyboardLocale = keyof typeof TEXT;

type CharKey = {type: 'char'; value: string; label: string; grow?: number};
type ControlKey = {type: 'control'; id: string; label: string; grow?: number; repeat?: boolean; className?: string};
type KeyDef = CharKey | ControlKey;
const ch = (value: string): CharKey => ({type: 'char', value, label: value});
const ctl = (id: string, label: string, extra: Partial<ControlKey> = {}): ControlKey => ({type: 'control', id, label, ...extra});

function alphaRows(shifted: boolean): KeyDef[][] {
  const letter = (c: string) => ch(shifted ? c.toUpperCase() : c);
  return [
    'qwertyuiop'.split('').map(letter),
    'asdfghjkl'.split('').map(letter),
    [ctl('shift', '⇧', {grow: 1.35, className: 'control'}), ...'zxcvbnm'.split('').map(letter), ctl('backspace', '⌫', {grow: 1.35, repeat: true, className: 'control'})],
  ];
}
function bottomRow(mode: KeyboardMode): KeyDef[] {
  // Phone keyboard convention: the layout toggle reads 123 on letters, ABC on
  // digits (it returns to the letter layout) and 123 again on symbols, where
  // it steps back to the numeric layout first.
  const label = mode === 'num' ? 'ABC' : '123';
  return [
    ctl('numbers', label, {grow: 1.2, className: 'control'}),
    ctl('language', '', {grow: 1.2, className: 'control language'}),
    ctl('space', '', {grow: 4.6}),
    ctl('enter', '↵', {grow: 1.5, className: 'control'}),
  ];
}
// Shell punctuation drives the numeric and symbol layouts: $, pipe, quotes and
// friends matter more here than the consumer characters a phone keyboard offers.
function numberRows(): KeyDef[][] {
  return [
    '1234567890'.split('').map(ch),
    ['-', '/', ':', ';', '(', ')', '$', '@', '"'].map(ch),
    [ctl('symbols', '#+=', {grow: 1.35, className: 'control'}), ...'.,?!%\''.split('').map(ch), ctl('backspace', '⌫', {grow: 1.35, repeat: true, className: 'control'})],
  ];
}
function symbolRows(chinese: boolean): KeyDef[][] {
  return [
    ['[', ']', '{', '}', '#', '%', '^', '*', '+', '='].map(ch),
    (chinese ? ['，', '。', '！', '？', '；', '：', '“', '”', '￥'] : ['_', '\\', '|', '~', '<', '>', '`', "'", '’']).map(ch),
    [ctl('numbers', '123', {grow: 1.35, className: 'control'}), ctl('home', 'Home', {className: 'control'}), ctl('end', 'End', {className: 'control'}), ctl('pgup', 'PgUp', {className: 'control'}), ctl('pgdn', 'PgDn', {className: 'control'}), ctl('backspace', '⌫', {grow: 1.35, repeat: true, className: 'control'})],
  ];
}
// The terminal row stays visible across every layout: escape, tab, modifiers
// and arrows are as frequent as letters in a shell, unlike consumer keyboards.
function terminalRow(): KeyDef[] {
  return [
    ctl('escape', 'Esc', {className: 'control'}),
    ctl('tab', 'Tab', {className: 'control'}),
    ctl('ctrl', 'Ctrl', {className: 'control'}),
    ctl('alt', 'Alt', {className: 'control'}),
    ctl('left', '←', {className: 'control', repeat: true}),
    ctl('up', '↑', {className: 'control', repeat: true}),
    ctl('down', '↓', {className: 'control', repeat: true}),
    ctl('right', '→', {className: 'control', repeat: true}),
  ];
}

const SPECIAL_NAMES: Record<string, 'Esc' | 'Tab' | 'Up' | 'Down' | 'Left' | 'Right' | 'Home' | 'End' | 'PgUp' | 'PgDn'> = {
  escape: 'Esc', tab: 'Tab', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pgup: 'PgUp', pgdn: 'PgDn',
};
function remainingPinyin(state: PinyinState | null): string {
  const preedit = `${state?.preeditHead || ''}${state?.preeditBody || ''}${state?.preeditTail || ''}`;
  const parts = preedit.match(/[a-z]+/gi);
  return parts ? parts.join('').toLowerCase() : '';
}

export function createTerminalKeyboard({getTarget = () => null, locale = () => 'zh-CN' as KeyboardLocale,
  onVisibilityChange = () => {}, onGeometryChange = () => {}, onSizeChange = () => {}, onLayoutChange = () => {}, onPinnedChange = () => {},
  surfaceOpacity = 0.30, initialSize = 'compact', initialLayout = null, initialPinned = false,
  createClient = () => createPinyinClient({wasmDir: '/rime'}),
}: {
  getTarget?: () => KeyboardTarget | null;
  locale?: () => KeyboardLocale;
  onVisibilityChange?: (open: boolean, reason?: string) => void;
  onGeometryChange?: (panel: HTMLElement) => void;
  onSizeChange?: (size: KeyboardSize) => void;
  onLayoutChange?: (layout: KeyboardLayout | null) => void;
  onPinnedChange?: (pinned: boolean) => void;
  surfaceOpacity?: number;
  initialSize?: KeyboardSize;
  initialLayout?: KeyboardLayout | null;
  initialPinned?: boolean;
  // Tests substitute a scripted client; production always uses the RIME wasm
  // worker with its main-thread fallback.
  createClient?: () => PinyinClient;
} = {}) {
  const client = createClient();
  const panel = document.createElement('div');
  panel.className = 'hub-virtual-keyboard';
  panel.hidden = true;
  panel.setAttribute('role', 'group');
  const applyOpacity = (value: number) => {
    panel.style.setProperty('--hub-vkbd-surface-alpha', value.toFixed(2));
    panel.style.setProperty('--hub-vkbd-key-alpha', Math.min(.96, value + .12).toFixed(2));
  };
  applyOpacity(surfaceOpacity);
  const tr = (key: keyof typeof TEXT['en']) => (TEXT[locale()] || TEXT.en)[key] || TEXT.en[key] || key;
  panel.innerHTML = `
    <div class="hub-vkbd-top">
      <button type="button" class="hub-vkbd-tool drag" tabindex="-1" aria-label="${tr('drag')}">⠿</button>
      <button type="button" class="hub-vkbd-tool pin" tabindex="-1" aria-label="${tr('pin')}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 11V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v7"/><path d="M5 15h14"/><path d="M9 11l-2 4h10l-2-4"/></svg></button>
      <div class="hub-vkbd-spacer"></div>
      <button type="button" class="hub-vkbd-tool collapse" tabindex="-1" aria-label="${tr('collapseKeyboard')}">⌄</button>
      <button type="button" class="hub-vkbd-tool close" tabindex="-1" aria-label="${tr('close')}">×</button>
    </div>
    <div class="hub-vkbd-rows"></div>
    <div class="hub-vkbd-inputbar">
      <div class="hub-vkbd-preedit" aria-live="polite"></div>
      <div class="hub-vkbd-candidates"></div>
      <div class="hub-vkbd-status"></div>
    </div>
    <button type="button" class="hub-vkbd-resize" tabindex="-1" aria-label="${tr('resize')}">◢</button>`;

  const preeditEl = panel.querySelector<HTMLElement>('.hub-vkbd-preedit')!;
  const candidatesEl = panel.querySelector<HTMLElement>('.hub-vkbd-candidates')!;
  const statusEl = panel.querySelector<HTMLElement>('.hub-vkbd-status')!;
  const rowsEl = panel.querySelector<HTMLElement>('.hub-vkbd-rows')!;
  const closeButton = panel.querySelector<HTMLButtonElement>('.hub-vkbd-tool.close')!;
  const collapseButton = panel.querySelector<HTMLButtonElement>('.hub-vkbd-tool.collapse')!;
  const inputbarEl = panel.querySelector<HTMLElement>('.hub-vkbd-inputbar')!;
  const pinButton = panel.querySelector<HTMLButtonElement>('.hub-vkbd-tool.pin')!;
  const dragButton = panel.querySelector<HTMLButtonElement>('.hub-vkbd-tool.drag')!;
  const resizeButton = panel.querySelector<HTMLButtonElement>('.hub-vkbd-resize')!;
  panel.setAttribute('aria-label', tr('group'));

  // Deliberate deviation from the iVnc original: a terminal's dominant input
  // is ASCII shell text, so letters start in english mode. Chinese is one tap
  // away and the heavy wasm engine never loads for users who stay in english.
  let visible = false;
  let mode: KeyboardMode = 'en';
  // Modifier states cycle 0 → 1 (one-shot) → 2 (locked) → 0. Armed modifiers
  // disarm after the next effective key; locked ones stay until toggled off.
  const modifiers = {shift: 0, ctrl: 0, alt: 0};
  let composition = '';
  let pinyinState: PinyinState | null = null;
  let engineStatus: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  let engineError: string | null = null;
  let inputGeneration = 0;
  let disposed = false;
  let activePress: {button: HTMLElement | null; delay: ReturnType<typeof setTimeout>; interval: ReturnType<typeof setInterval>; finish: ((event: PointerEvent) => void) | null} | null = null;
  let lastLanguage: 'zh' | 'en' = 'en';
  let size: KeyboardSize = initialSize === 'standard' ? 'standard' : 'compact';
  panel.classList.toggle('standard', size === 'standard');
  let pinned = !!initialPinned;
  let collapsed = false;
  let customLayout = normalizeLayout(initialLayout);
  let layoutClampFrame = 0;

  function normalizeLayout(value: KeyboardLayout | null): KeyboardLayout | null {
    if (!value || typeof value !== 'object') return null;
    const layout: Partial<KeyboardLayout> = {};
    for (const key of ['x', 'y', 'width', 'keyHeight'] as const) {
      if (Number.isFinite(value[key])) (layout as Record<string, number>)[key] = value[key]!;
    }
    return Number.isFinite(layout.x) && Number.isFinite(layout.y) && Number.isFinite(layout.width) ? layout as KeyboardLayout : null;
  }

  function clampLayout(layout: KeyboardLayout | null): KeyboardLayout | null {
    if (!layout) return null;
    const maxWidth = Math.max(240, window.innerWidth || 390);
    const minWidth = Math.min(280, maxWidth);
    const width = Math.max(minWidth, Math.min(maxWidth, layout.width));
    const next = {...layout, width};
    if (Number.isFinite(next.keyHeight)) next.keyHeight = Math.max(28, Math.min(72, next.keyHeight!));
    const height = panel.getBoundingClientRect().height || 180;
    next.x = Math.max(0, Math.min(Math.max(0, (window.innerWidth || width) - width), next.x));
    next.y = Math.max(0, Math.min(Math.max(0, (window.innerHeight || 390) - height), next.y));
    return next;
  }

  function persistLayout() {
    onLayoutChange(customLayout ? {...customLayout} : null);
  }

  function applyLayout() {
    customLayout = clampLayout(customLayout);
    if (!customLayout) {
      panel.classList.remove('free');
      for (const property of ['left', 'top', 'bottom', 'width', 'transform']) panel.style.removeProperty(property);
      panel.style.removeProperty('--hub-vkbd-key-height');
      panel.style.removeProperty('--hub-vkbd-key-font');
      return;
    }
    panel.classList.add('free');
    panel.style.bottom = 'auto';
    panel.style.width = `${customLayout.width}px`;
    panel.style.transform = 'none';
    if (Number.isFinite(customLayout.keyHeight)) {
      panel.style.setProperty('--hub-vkbd-key-height', `${customLayout.keyHeight}px`);
      panel.style.setProperty('--hub-vkbd-key-font', `${Math.max(13, Math.min(22, customLayout.keyHeight! * .42)).toFixed(1)}px`);
    } else {
      panel.style.removeProperty('--hub-vkbd-key-height');
      panel.style.removeProperty('--hub-vkbd-key-font');
    }
    customLayout = clampLayout(customLayout);
    panel.style.left = `${customLayout!.x}px`;
    panel.style.top = `${customLayout!.y}px`;
  }

  function scheduleLayoutClamp() {
    if (!customLayout || layoutClampFrame) return;
    layoutClampFrame = requestAnimationFrame(() => {
      layoutClampFrame = 0;
      if (!customLayout || disposed) return;
      applyLayout();
    });
  }

  function captureLayout() {
    const rect = panel.getBoundingClientRect();
    customLayout = clampLayout({
      x: rect.left,
      y: rect.top,
      width: rect.width,
      keyHeight: customLayout?.keyHeight,
    });
    applyLayout();
  }

  function measuredKeyHeight() {
    return rowsEl.querySelector('.hub-vkbd-key')?.getBoundingClientRect().height || (size === 'standard' ? 52 : 40);
  }

  function bindMove(button: HTMLElement, begin: (event: PointerEvent) => {pointerId: number; clientX: number; clientY: number} & Record<string, number>, move: (event: PointerEvent, state: never) => void, end: (event: PointerEvent, state: never) => void) {
    let state: (ReturnType<typeof begin>) | null = null;
    button.addEventListener('pointerdown', event => {
      event.preventDefault();
      event.stopPropagation();
      state = begin(event);
      button.setPointerCapture?.(event.pointerId);
    });
    button.addEventListener('pointermove', event => {
      if (!state || event.pointerId !== state.pointerId) return;
      event.preventDefault();
      move(event, state as never);
    });
    const finish = (event: PointerEvent) => {
      if (!state || event.pointerId !== state.pointerId) return;
      end(event, state as never);
      state = null;
    };
    button.addEventListener('pointerup', finish);
    button.addEventListener('pointercancel', finish);
  }

  bindMove(dragButton, event => {
    captureLayout();
    return {pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, x: customLayout!.x, y: customLayout!.y};
  }, (event, state: {x: number; y: number; clientX: number; clientY: number}) => {
    customLayout = clampLayout({...customLayout!, x: state.x + event.clientX - state.clientX, y: state.y + event.clientY - state.clientY});
    applyLayout();
    notifyGeometry();
  }, () => persistLayout());

  bindMove(resizeButton, event => {
    captureLayout();
    if (!Number.isFinite(customLayout!.keyHeight)) customLayout!.keyHeight = measuredKeyHeight();
    return {pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, width: customLayout!.width, keyHeight: customLayout!.keyHeight!};
  }, (event, state: {width: number; keyHeight: number; clientX: number; clientY: number}) => {
    customLayout = clampLayout({
      ...customLayout!,
      width: state.width + event.clientX - state.clientX,
      keyHeight: state.keyHeight + (event.clientY - state.clientY) * .28,
    });
    applyLayout();
    notifyGeometry();
  }, () => persistLayout());

  function setPinned(value: boolean, notify = true) {
    pinned = !!value;
    pinButton.classList.toggle('toggled', pinned);
    pinButton.setAttribute('aria-label', pinned ? tr('unpin') : tr('pin'));
    pinButton.setAttribute('aria-pressed', String(pinned));
    if (notify) onPinnedChange(pinned);
  }

  pinButton.addEventListener('pointerdown', event => {
    event.preventDefault();
    event.stopPropagation();
    setPinned(!pinned);
  });

  function setCollapsed(value: boolean) {
    collapsed = !!value;
    panel.classList.toggle('collapsed', collapsed);
    collapseButton.textContent = collapsed ? '⌃' : '⌄';
    collapseButton.setAttribute('aria-label', collapsed ? tr('expandKeyboard') : tr('collapseKeyboard'));
    collapseButton.setAttribute('aria-pressed', String(collapsed));
    if (collapsed) {
      if (!pinned) setPinned(true);
      cancelComposition();
    }
    notifyGeometry();
  }

  collapseButton.addEventListener('pointerdown', event => {
    event.preventDefault();
    event.stopPropagation();
    setCollapsed(!collapsed);
  });

  const clampAfterViewportChange = () => {
    if (!customLayout) return;
    applyLayout();
    persistLayout();
    notifyGeometry();
  };
  window.addEventListener('resize', clampAfterViewportChange);

  function target() {
    try {return getTarget() || null;} catch {return null;}
  }

  function notifyGeometry() {
    onGeometryChange(panel);
  }

  function setStatus(text = '') {
    statusEl.textContent = text;
  }

  function setMode(next: KeyboardMode, automatic = false) {
    if (!['en', 'zh', 'num', 'symbol'].includes(next)) return;
    if (mode !== next) cancelComposition();
    mode = next;
    if (next === 'en' || next === 'zh') lastLanguage = next;
    if (!automatic && next === 'zh') prepareEngine();
    renderRows();
    renderCandidates();
  }

  function prepareEngine() {
    if (engineStatus === 'ready' || engineStatus === 'loading') return;
    engineStatus = 'loading';
    renderCandidates();
    client.ready().then(() => {
      engineStatus = 'ready';
      if (composition) updateComposition();
      renderCandidates();
    }).catch(error => {
      engineError = String((error as Error)?.message || error);
      engineStatus = 'error';
      renderCandidates();
    });
  }

  function sendBytes(data: string) {
    const current = target();
    if (!current?.writable() || !data) return false;
    current.send(data);
    return true;
  }

  function appCursor() {
    try {return !!target()?.applicationCursorKeys();} catch {return false;}
  }

  function effectiveModifiers(): Modifiers {
    return {ctrl: modifiers.ctrl > 0, alt: modifiers.alt > 0, shift: modifiers.shift > 0};
  }

  function disarmModifiers() {
    let changed = false;
    for (const key of ['shift', 'ctrl', 'alt'] as const) {
      if (modifiers[key] === 1) {modifiers[key] = 0; changed = true;}
    }
    if (changed) renderRows();
  }

  function cancelComposition() {
    inputGeneration++;
    composition = '';
    pinyinState = null;
    void client.clear().catch(() => {});
    renderCandidates();
  }

  function updateComposition() {
    const generation = ++inputGeneration;
    renderCandidates();
    if (!composition) {
      pinyinState = null;
      renderCandidates();
      return;
    }
    prepareEngine();
    if (engineStatus === 'error') return;
    void client.input(composition).then(state => {
      if (disposed || generation !== inputGeneration) return;
      pinyinState = state;
      renderCandidates();
    }).catch(() => {
      if (generation !== inputGeneration) return;
      engineStatus = 'error';
      pinyinState = null;
      renderCandidates();
    });
  }

  async function selectCandidate(index: number) {
    if (!composition || engineStatus === 'loading') return;
    const currentTarget = target();
    const generation = ++inputGeneration;
    const visibleState = pinyinState;
    const selectedText = visibleState?.candidates?.[index]?.text || '';
    try {
      const state = await client.pick(index);
      if (disposed || generation !== inputGeneration || currentTarget !== target()) return;
      const committed = state?.committed || selectedText || '';
      if (committed && currentTarget?.writable()) currentTarget.send(committed);
      composition = remainingPinyin(state);
      pinyinState = state;
      if (composition) {
        const synced = await client.syncInput(composition);
        if (!disposed && generation === inputGeneration) {
          pinyinState = synced;
          renderCandidates();
        }
      } else {
        pinyinState = null;
        void client.clear().catch(() => {});
        renderCandidates();
      }
    } catch {
      if (!disposed && generation === inputGeneration) {
        engineStatus = 'error';
        renderCandidates();
      }
    }
  }

  function performControl(key: ControlKey) {
    const id = key.id;
    if (id === 'language') {
      setMode(mode === 'zh' ? 'en' : 'zh');
      return;
    }
    if (id === 'numbers') {setMode(mode === 'num' ? lastLanguage : 'num'); return;}
    if (id === 'symbols') {setMode(mode === 'symbol' ? 'num' : 'symbol'); return;}
    if (id === 'shift' || id === 'ctrl' || id === 'alt') {
      const state = modifiers[id];
      modifiers[id] = state === 0 ? 1 : state === 1 ? 2 : 0;
      renderRows();
      return;
    }
    const mods = effectiveModifiers();
    if (id === 'backspace') {
      if (mode === 'zh' && composition) {
        composition = composition.slice(0, -1);
        updateComposition();
      } else sendBytes(mods.alt ? '\x1b\x7f' : '\x7f');
      disarmModifiers();
      return;
    }
    if (id === 'enter') {
      if (mode === 'zh' && composition) {
        void selectCandidate(pinyinState?.highlightedIndex ?? 0);
      } else sendBytes(mods.alt ? '\x1b\r' : '\r');
      disarmModifiers();
      return;
    }
    if (id === 'space') {
      if (mode === 'zh' && composition) void selectCandidate(pinyinState?.highlightedIndex ?? 0);
      else sendBytes(encodeChar(' ', mods));
      disarmModifiers();
      return;
    }
    if (id === 'escape') {
      if (composition) cancelComposition();
      else sendBytes(encodeSpecial('Esc', mods, appCursor()));
      disarmModifiers();
      return;
    }
    if (SPECIAL_NAMES[id]) {
      sendBytes(encodeSpecial(SPECIAL_NAMES[id], mods, appCursor()));
      disarmModifiers();
    }
  }

  function performKey(key: KeyDef) {
    if (key.type === 'control') {
      performControl(key);
      return;
    }
    const value = key.value;
    if (mode === 'zh' && /^[a-zA-Z]$/.test(value)) {
      composition += value.toLowerCase();
      updateComposition();
      disarmModifiers();
      return;
    }
    sendBytes(encodeChar(value, effectiveModifiers()));
    disarmModifiers();
  }

  function releaseActive() {
    if (!activePress) return;
    clearTimeout(activePress.delay);
    clearInterval(activePress.interval);
    if (activePress.finish) {
      window.removeEventListener('pointerup', activePress.finish, true);
      window.removeEventListener('pointercancel', activePress.finish, true);
    }
    activePress.button?.classList.remove('active');
    activePress = null;
  }

  function pressButton(button: HTMLElement, key: KeyDef, event: PointerEvent) {
    event.preventDefault();
    event.stopPropagation();
    releaseActive();
    button.classList.add('active');
    // Modifier disarm re-renders the rows synchronously inside performKey,
    // destroying this button mid-press. Listen for the release on the window by
    // pointer id so a held repeat key can never stick after its element is gone.
    const pointerId = event.pointerId;
    const state = {button, delay: 0 as unknown as ReturnType<typeof setTimeout>, interval: 0 as unknown as ReturnType<typeof setInterval>, finish: null as null | ((event: PointerEvent) => void)};
    activePress = state;
    state.finish = (release: PointerEvent) => {
      if (release.pointerId !== pointerId) return;
      window.removeEventListener('pointerup', state.finish!, true);
      window.removeEventListener('pointercancel', state.finish!, true);
      releaseActive();
    };
    window.addEventListener('pointerup', state.finish, true);
    window.addEventListener('pointercancel', state.finish, true);
    performKey(key);
    if (key.type === 'control' && key.repeat) {
      state.delay = setTimeout(() => {
        if (activePress === state) state.interval = setInterval(() => performKey(key), 58);
      }, 430);
    }
  }

  function modifierLabel(id: string) {
    return id === 'shift' ? '⇧' : id === 'ctrl' ? 'Ctrl' : 'Alt';
  }

  function keyButton(key: KeyDef) {
    const button = document.createElement('button');
    button.type = 'button';
    button.tabIndex = -1;
    button.className = `hub-vkbd-key ${(key as ControlKey).className || ''}`;
    if (key.grow) button.style.setProperty('--grow', String(key.grow));
    if (key.type === 'control') {
      if (key.id === 'language') button.textContent = mode === 'zh' ? tr('en') : tr('zh');
      else if (key.id === 'space') button.textContent = tr('space');
      else if (['shift', 'ctrl', 'alt'].includes(key.id)) {
        button.textContent = modifierLabel(key.id);
        const state = modifiers[key.id as 'shift' | 'ctrl' | 'alt'];
        button.classList.toggle('armed', state === 1);
        button.classList.toggle('toggled', state === 2);
        button.setAttribute('aria-pressed', String(state > 0));
      } else button.textContent = key.label;
    } else button.textContent = key.label;
    button.setAttribute('aria-label', button.textContent || (key as ControlKey).id || (key as CharKey).value);
    button.addEventListener('pointerdown', event => pressButton(button, key, event));
    button.addEventListener('contextmenu', event => event.preventDefault());
    return button;
  }

  function layoutRows() {
    if (mode === 'num') return numberRows();
    if (mode === 'symbol') return symbolRows(lastLanguage === 'zh');
    return alphaRows(modifiers.shift > 0);
  }

  function renderRows() {
    rowsEl.replaceChildren();
    const rows = [terminalRow(), ...layoutRows(), bottomRow(mode)];
    for (const row of rows) {
      const div = document.createElement('div');
      div.className = 'hub-vkbd-row';
      for (const key of row) div.appendChild(keyButton(key));
      rowsEl.appendChild(div);
    }
    notifyGeometry();
  }

  function renderCandidates() {
    const showZh = mode === 'zh';
    inputbarEl.classList.remove('active');
    preeditEl.textContent = showZh ? composition : '';
    candidatesEl.replaceChildren();
    setStatus('');
    const current = target();
    if (!current?.writable()) {
      inputbarEl.classList.add('active');
      setStatus(tr('noTarget'));
      return;
    }
    if (!showZh) return;
    if (engineStatus === 'loading' && composition) {inputbarEl.classList.add('active'); setStatus(tr('loading')); return;}
    if (engineStatus === 'error') {inputbarEl.classList.add('active'); setStatus(tr('engineError')); return;}
    if (!composition) return;
    inputbarEl.classList.add('active');
    const state = pinyinState;
    const candidates = state?.candidates || [];
    if (!candidates.length) {setStatus(engineStatus === 'loading' ? tr('loading') : ''); return;}
    candidates.forEach((candidate, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.className = 'hub-vkbd-candidate' + (index === (state?.highlightedIndex ?? 0) ? ' active' : '');
      button.textContent = `${index + 1}.${candidate.text}`;
      button.addEventListener('pointerdown', event => {
        event.preventDefault();
        event.stopPropagation();
        void selectCandidate(index);
      });
      candidatesEl.appendChild(button);
    });
  }

  function open() {
    if (disposed) return true;
    if (visible) {
      if (collapsed) setCollapsed(false);
      return true;
    }
    visible = true;
    panel.classList.toggle('collapsed', collapsed);
    panel.hidden = false;
    // Warm the engine while the user is still reaching for the first key;
    // without this the first zh keystroke pays the full wasm startup latency.
    if (mode === 'zh') prepareEngine();
    renderRows();
    renderCandidates();
    onVisibilityChange(true);
    requestAnimationFrame(notifyGeometry);
    return true;
  }

  function close(reason = 'manual') {
    if (!visible) return;
    if (pinned && ['manual', 'button', 'toggle'].includes(reason)) setPinned(false);
    if (collapsed) setCollapsed(false);
    releaseActive();
    cancelComposition();
    visible = false;
    panel.hidden = true;
    onVisibilityChange(false, reason);
    notifyGeometry();
  }

  closeButton.addEventListener('pointerdown', event => {
    event.preventDefault();
    event.stopPropagation();
    close('button');
  });
  panel.addEventListener('pointerdown', event => {
    if (event.target === panel) event.preventDefault();
    event.stopPropagation();
  });

  const resizeObserver = new ResizeObserver(() => {scheduleLayoutClamp(); notifyGeometry();});
  resizeObserver.observe(panel);

  applyLayout();
  setPinned(pinned, false);
  renderRows();
  return {
    element: panel,
    open,
    close,
    toggle(desired?: boolean) {
      const next = desired ?? !visible;
      if (next) open(); else close('toggle');
      return visible;
    },
    isOpen: () => visible,
    cancelComposition,
    refreshContext() {
      renderRows();
      renderCandidates();
    },
    relocale() {
      closeButton.setAttribute('aria-label', tr('close'));
      collapseButton.setAttribute('aria-label', collapsed ? tr('expandKeyboard') : tr('collapseKeyboard'));
      pinButton.setAttribute('aria-label', pinned ? tr('unpin') : tr('pin'));
      dragButton.setAttribute('aria-label', tr('drag'));
      resizeButton.setAttribute('aria-label', tr('resize'));
      panel.setAttribute('aria-label', tr('group'));
      renderRows();
      renderCandidates();
    },
    setMode,
    mode: () => mode,
    composition: () => composition,
    engineError: () => engineError,
    pinned: () => pinned,
    layout: () => customLayout ? {...customLayout} : null,
    setSurfaceOpacity(value: number) {
      const alpha = Math.max(.1, Math.min(1, Number(value) || .3));
      applyOpacity(alpha);
    },
    setSize(value: KeyboardSize) {
      if (!['compact', 'standard'].includes(value) || value === size) return;
      size = value;
      panel.classList.toggle('standard', size === 'standard');
      if (customLayout) {
        delete customLayout.keyHeight;
        applyLayout();
        persistLayout();
      }
      onSizeChange(size);
      notifyGeometry();
    },
    size: () => size,
    collapsed: () => collapsed,
    setCollapsed,
    destroy() {
      disposed = true;
      releaseActive();
      resizeObserver.disconnect();
      if (layoutClampFrame) cancelAnimationFrame(layoutClampFrame);
      window.removeEventListener('resize', clampAfterViewportChange);
      client.destroy();
      panel.remove();
    },
  };
}
export type TerminalKeyboard = ReturnType<typeof createTerminalKeyboard>;
