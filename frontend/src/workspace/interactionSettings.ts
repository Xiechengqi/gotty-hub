import {useEffect, useRef, useState} from 'react';
import type {KeyboardLayout, KeyboardSize} from '../terminal/virtual-keyboard/keyboard-controller';

export const interactionSettingsKey = (account: string) => `gotty-hub:interaction:${encodeURIComponent(account)}`;
export function defaultTabSwipe(device: Pick<Navigator, 'platform' | 'userAgent' | 'maxTouchPoints'> = navigator): boolean {
  return /Mac/.test(device.platform + ' ' + device.userAgent) || device.maxTouchPoints > 0;
}
export type MobileKeyboardMode = 'system' | 'builtin';
export type VirtualKeyboardPrefs = {
  mode: MobileKeyboardMode;
  opacity: number;
  size: KeyboardSize;
  pinned: boolean;
  layout: KeyboardLayout | null;
};
export const DEFAULT_KEYBOARD_PREFS: VirtualKeyboardPrefs = {mode: 'builtin', opacity: 30, size: 'compact', pinned: false, layout: null};

function validLayout(value: unknown): KeyboardLayout | null {
  const v = value as Partial<KeyboardLayout> | null;
  if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.width)) return null;
  const layout: KeyboardLayout = {x: v.x!, y: v.y!, width: v.width!};
  if (Number.isFinite(v.keyHeight)) layout.keyHeight = v.keyHeight!;
  return layout;
}
function readStored(account: string | undefined): {tabSwipe?: boolean; keyboard?: unknown} {
  try {
    const saved = account && JSON.parse(localStorage.getItem(interactionSettingsKey(account)) || 'null');
    if (saved?.schemaVersion === 1) return saved;
  } catch { /* Use defaults if storage is blocked or invalid. */ }
  return {};
}
export function readTabSwipe(account: string | undefined): boolean {
  const saved = readStored(account);
  return typeof saved.tabSwipe === 'boolean' ? saved.tabSwipe : defaultTabSwipe();
}
export function readKeyboardPrefs(account: string | undefined): VirtualKeyboardPrefs {
  const raw = (readStored(account).keyboard || {}) as Partial<VirtualKeyboardPrefs>;
  return {
    mode: raw.mode === 'system' || raw.mode === 'builtin' ? raw.mode : DEFAULT_KEYBOARD_PREFS.mode,
    opacity: Number.isFinite(raw.opacity) ? Math.max(10, Math.min(100, Math.round(raw.opacity!))) : DEFAULT_KEYBOARD_PREFS.opacity,
    size: raw.size === 'standard' ? 'standard' : 'compact',
    pinned: raw.pinned === true,
    layout: validLayout(raw.layout),
  };
}
function writeStored(account: string, update: {tabSwipe?: boolean; keyboard?: VirtualKeyboardPrefs}) {
  const merged = {
    schemaVersion: 1,
    tabSwipe: update.tabSwipe ?? readTabSwipe(account),
    keyboard: update.keyboard ?? readKeyboardPrefs(account),
  };
  try {localStorage.setItem(interactionSettingsKey(account), JSON.stringify(merged));}
  catch { /* Keep the setting for this session when storage is blocked. */ }
  return merged;
}

// Hardware-dependent choices stay in this browser, outside account appearance.
export function useInteractionSettings(account?: string) {
  const owner = useRef(account); owner.current = account;
  const read = (acc?: string) => ({tabSwipe: readTabSwipe(acc), keyboardPrefs: readKeyboardPrefs(acc)});
  const [state, setState] = useState(() => ({account, ...read(account)}));
  useEffect(() => {
    const refresh = () => setState({account, ...read(account)});
    const storage = (event: StorageEvent) => {
      if (event.key === null || account && event.key === interactionSettingsKey(account)) refresh();
    };
    refresh(); window.addEventListener('storage', storage);
    return () => window.removeEventListener('storage', storage);
  }, [account]);
  const current = state.account === account ? state : {account, ...read(account)};
  const persist = (update: {tabSwipe?: boolean; keyboard?: VirtualKeyboardPrefs}) => {
    if (!account || owner.current !== account) throw Error('authentication_required');
    // Apply the merged values even when the write itself is blocked so the
    // choice survives for this session, matching the original tabSwipe rule.
    const merged = writeStored(account, update);
    setState({account, tabSwipe: merged.tabSwipe, keyboardPrefs: merged.keyboard});
  };
  return {
    tabSwipe: current.tabSwipe,
    defaultTabSwipe: defaultTabSwipe(),
    keyboardPrefs: current.keyboardPrefs,
    saveTabSwipe: (tabSwipe: boolean) => persist({tabSwipe}),
    saveKeyboardPrefs: (keyboard: VirtualKeyboardPrefs) => persist({keyboard}),
    // Direct-manipulation updates (drag, resize, pin) apply immediately rather
    // than waiting for a settings dialog draft to be saved.
    updateKeyboardPrefs: (update: Partial<VirtualKeyboardPrefs>) => persist({keyboard: {...readKeyboardPrefs(account), ...update}}),
  };
}
