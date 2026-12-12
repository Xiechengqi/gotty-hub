import {useEffect, useRef} from 'react';
import {createTerminalKeyboard, type KeyboardTarget, type TerminalKeyboard, type KeyboardLocale} from './keyboard-controller';
import type {VirtualKeyboardPrefs} from '../../workspace/interactionSettings';
import './virtual-keyboard.css';

export type VirtualKeyboardApi = TerminalKeyboard;

// Owns the single application-level keyboard instance. The controller is
// imperative and framework-free; this hook recreates it per account and keeps
// live preferences in sync without disturbing open composition state.
export function useVirtualKeyboard({account, prefs, getTarget, locale, onGeometryChange, onVisibilityChange, onPrefsChange}: {
  account?: string;
  prefs: VirtualKeyboardPrefs;
  getTarget: () => KeyboardTarget | null;
  locale: string;
  onGeometryChange: (panel: HTMLElement) => void;
  onVisibilityChange: (open: boolean, reason?: string) => void;
  onPrefsChange: (update: Partial<VirtualKeyboardPrefs>) => void;
}) {
  const keyboard = useRef<VirtualKeyboardApi | null>(null);
  const callbacks = useRef({getTarget, onGeometryChange, onVisibilityChange, onPrefsChange, locale});
  callbacks.current = {getTarget, onGeometryChange, onVisibilityChange, onPrefsChange, locale};
  useEffect(() => {
    const instance = createTerminalKeyboard({
      getTarget: () => callbacks.current.getTarget(),
      locale: () => (callbacks.current.locale === 'zh-CN' ? 'zh' : 'en') as KeyboardLocale,
      surfaceOpacity: Math.max(10, Math.min(100, prefs.opacity)) / 100,
      initialSize: prefs.size,
      initialLayout: prefs.layout,
      initialPinned: prefs.pinned,
      onGeometryChange: panel => callbacks.current.onGeometryChange(panel),
      onVisibilityChange: (open, reason) => callbacks.current.onVisibilityChange(open, reason),
      onPinnedChange: pinned => callbacks.current.onPrefsChange({pinned}),
      onLayoutChange: layout => callbacks.current.onPrefsChange({layout}),
      onSizeChange: size => callbacks.current.onPrefsChange({size}),
    });
    document.body.appendChild(instance.element);
    keyboard.current = instance;
    if (instance.pinned()) requestAnimationFrame(() => instance.open());
    return () => {
      keyboard.current = null;
      instance.destroy();
    };
  // The keyboard DOM and its composition state belong to the account session;
  // preference edits flow in through the sync effect instead of a rebuild.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);
  useEffect(() => {
    keyboard.current?.setSurfaceOpacity(Math.max(10, Math.min(100, prefs.opacity)) / 100);
  }, [prefs.opacity]);
  useEffect(() => {
    if (keyboard.current && keyboard.current.size() !== prefs.size) keyboard.current.setSize(prefs.size);
  }, [prefs.size]);
  useEffect(() => {
    keyboard.current?.relocale();
  }, [locale]);
  return keyboard;
}
