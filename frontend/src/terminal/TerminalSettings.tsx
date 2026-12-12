import {useEffect, useRef, useState} from 'react';
import {RiCheckLine} from '@remixicon/react';
import {BUILTIN_THEMES, FONT_FAMILIES, FONT_SIZES, themeLabel, type Appearance} from '@gotty/terminal-core/appearance';
import {ensureFont, fontState, inspectFontCache, subscribeFonts, type FontState} from '@gotty/terminal-core/fonts';
import {Button} from '@/components/base/buttons/button';
import {Slider} from '@/components/base/slider/slider';
import {Input} from '@/components/base/input/input';
import {Checkbox} from '@/components/base/checkbox/checkbox';
import {Modal, ModalBody, ModalFooter, ModalHeader} from '@/components/base/modal/modal';
import {errorText} from '../errors';
import {DEFAULT_SETTINGS, DEFAULT_TAB_BAR_TRANSPARENCY, migrateAppearance, validSettings, type SettingsSnapshot, type TerminalSettings as Settings} from './settings';
import {TerminalPreview} from './TerminalPreview';
import {DEFAULT_KEYBOARD_PREFS, type MobileKeyboardMode} from '../workspace/interactionSettings';
import type {KeyboardSize} from './virtual-keyboard/keyboard-controller';

export type KeyboardSettingsDraft = {mode: MobileKeyboardMode; opacity: number; size: KeyboardSize};

export function TerminalSettings({open, onClose, snapshot, legacy, locale, loading, loadError, onSave, onPreviewTransparency, tabSwipe, defaultTabSwipe, keyboardPrefs}: {
  open: boolean; onClose: () => void; snapshot: SettingsSnapshot; legacy?: Appearance; locale: string; loading: boolean;
  onPreviewTransparency?: (value: number | null) => void;
  tabSwipe: boolean; defaultTabSwipe: boolean; keyboardPrefs: KeyboardSettingsDraft;
  loadError: string; onSave: (settings: Settings, revision: number, tabSwipe: boolean, keyboard: KeyboardSettingsDraft) => Promise<void>;
}) {
  const zh = locale === 'zh-CN';
  const [draft, setDraft] = useState<Settings>(DEFAULT_SETTINGS);
  const [draftSwipe, setDraftSwipe] = useState(tabSwipe);
  const [draftKeyboard, setDraftKeyboard] = useState<KeyboardSettingsDraft>({mode: keyboardPrefs.mode, opacity: keyboardPrefs.opacity, size: keyboardPrefs.size});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingFont, setPendingFont] = useState<string | null>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [, redraw] = useState(0);
  const selection = useRef(0), revision = useRef(0);
  const latest = useRef({snapshot, legacy, tabSwipe, keyboardPrefs}); latest.current = {snapshot, legacy, tabSwipe, keyboardPrefs};
  useEffect(() => subscribeFonts(() => redraw(value => value + 1)), []);
  useEffect(() => {
    ++selection.current;
    if (!open) {setPreviewReady(false); return;}
    const initial = latest.current.snapshot.settings || migrateAppearance(latest.current.legacy);
    revision.current = latest.current.snapshot.revision;
    setDraft(initial); setDraftSwipe(latest.current.tabSwipe); setDraftKeyboard({mode: latest.current.keyboardPrefs.mode, opacity: latest.current.keyboardPrefs.opacity, size: latest.current.keyboardPrefs.size}); setPreviewReady(true); setError(''); setSaving(false); setPendingFont(null);
    void inspectFontCache();
    return () => {++selection.current;};
  }, [open]);
  useEffect(() => {
    if (open && previewReady) onPreviewTransparency?.(draft.tabBarTransparency ?? DEFAULT_TAB_BAR_TRANSPARENCY);
    else if (!open) onPreviewTransparency?.(null);
  }, [open, previewReady, draft.tabBarTransparency, onPreviewTransparency]);
  useEffect(() => () => onPreviewTransparency?.(null), [onPreviewTransparency]);
  async function selectFont(id: string) {
    const current = ++selection.current; setPendingFont(id); setError('');
    try {
      await ensureFont(id);
      if (current === selection.current) setDraft(value => ({...value, fontId: id}));
    } catch {if (current === selection.current) setError(zh ? '字体加载失败，请重试或选择其他字体。' : 'Unable to load this font. Retry or choose another font.');}
    finally {if (current === selection.current) setPendingFont(null);}
  }
  async function save() {
    if (saving || pendingFont || !validSettings(draft)) return;
    setSaving(true); setError('');
    try {if (fontState(draft.fontId) !== 'unavailable') await ensureFont(draft.fontId); await onSave(draft, revision.current, draftSwipe, draftKeyboard); onClose();}
    catch (error) {setError(errorText(error instanceof Error ? error.message : String(error), locale));}
    finally {setSaving(false);}
  }
  if (!open) return null;
  const labels: Record<FontState, string> = zh
    ? {downloadable: '点击下载', loading: '加载中…', cached: '已缓存', ready: '已加载', system: '系统字体', unavailable: '当前设备不可用', error: '下载失败，点击重试'}
    : {downloadable: 'Download', loading: 'Loading…', cached: 'Cached', ready: 'Loaded', system: 'System font', unavailable: 'Unavailable on this device', error: 'Download failed · Retry'};
  return <Modal isOpen={open} onOpenChange={value => {if (!value && !saving) onClose();}} isDismissable={!saving} isKeyboardDismissDisabled={saving} size="lg" className="terminal-settings-dialog" overlayClassName="terminal-settings-overlay">
    <ModalHeader title={zh ? '终端设置' : 'Terminal settings'} description={zh ? '外观应用于当前账号的全部终端，手势设置仅用于此浏览器。' : 'Appearance applies to all terminals in your account. Gestures apply only to this browser.'} closeLabel={zh ? '取消' : 'Cancel'} showCloseButton={!saving}/>
    <ModalBody><div className="flex flex-col gap-6">
      {(error || loadError) && <p role="alert" className="text-text-error-primary">{error || errorText(loadError, locale)}</p>}
      <section className="flex flex-col gap-2">
        <Slider label={zh ? 'Tab 背景透明度' : 'Tab background transparency'} thumbLabel={zh ? 'Tab 背景透明度（%）' : 'Tab background transparency (%)'} minValue={0} maxValue={100} step={1} value={draft.tabBarTransparency ?? DEFAULT_TAB_BAR_TRANSPARENCY} formatValue={value => `${value}%`} isDisabled={saving} onChange={value => setDraft(previous => ({...previous, tabBarTransparency: value}))}/>
        <p className="text-caption-1-regular text-text-secondary">{zh ? '0% 不透明 · 100% 完全透明' : '0% opaque · 100% transparent'}</p>
      </section>
      <section className="flex flex-col gap-2">
        <Checkbox isSelected={draftSwipe} onChange={setDraftSwipe} isDisabled={saving} aria-describedby="tab-swipe-description">{zh ? '横向滑动切换标签' : 'Swipe horizontally to switch tabs'}</Checkbox>
        <p id="tab-swipe-description" className="text-caption-1-regular text-text-secondary">{zh ? '仅此浏览器。触控板双指、触屏单指左右滑动可切换标签；终端内容需要左右滚动时，请在标签栏滑动。触屏长按标签可拖拽排序。' : 'Only this browser. Swipe with two fingers on a trackpad or one finger on a touchscreen. If the terminal scrolls horizontally, swipe over the tabs. Touch and hold a tab to reorder it.'}</p>
      </section>
      <section className="flex flex-col gap-2"><h3 className="text-body-medium text-text-primary">{zh ? '移动端键盘' : 'Mobile keyboard'}</h3>
        <div className="flex flex-wrap gap-2" role="group" aria-label={zh ? '键盘模式' : 'Keyboard mode'}>
          <Button size="small" variant="secondary" disabled={saving} aria-pressed={draftKeyboard.mode === 'builtin'} onClick={() => setDraftKeyboard(value => ({...value, mode: 'builtin'}))} trailingIcon={draftKeyboard.mode === 'builtin' ? RiCheckLine : undefined}>{zh ? '内置虚拟键盘' : 'Built-in virtual keyboard'}</Button>
          <Button size="small" variant="secondary" disabled={saving} aria-pressed={draftKeyboard.mode === 'system'} onClick={() => setDraftKeyboard(value => ({...value, mode: 'system'}))} trailingIcon={draftKeyboard.mode === 'system' ? RiCheckLine : undefined}>{zh ? '系统键盘' : 'System keyboard'}</Button>
        </div>
        <p className="text-caption-1-regular text-text-secondary">{zh ? '仅此浏览器。内置键盘不缩放终端画面、支持拼音输入，双击终端或点工具栏键盘按钮开关；系统键盘使用设备自带输入法并显示快捷键条。' : 'Only this browser. The built-in keyboard never resizes the terminal and supports pinyin input; double-tap the terminal or use the toolbar button to toggle it. System mode uses the device input method with the shortcut strip.'}</p>
        {draftKeyboard.mode === 'builtin' && <>
          <div className="flex flex-wrap gap-2" role="group" aria-label={zh ? '键盘尺寸' : 'Keyboard size'}>
            <Button size="small" variant="secondary" disabled={saving} aria-pressed={draftKeyboard.size === 'compact'} onClick={() => setDraftKeyboard(value => ({...value, size: 'compact'}))} trailingIcon={draftKeyboard.size === 'compact' ? RiCheckLine : undefined}>{zh ? '紧凑' : 'Compact'}</Button>
            <Button size="small" variant="secondary" disabled={saving} aria-pressed={draftKeyboard.size === 'standard'} onClick={() => setDraftKeyboard(value => ({...value, size: 'standard'}))} trailingIcon={draftKeyboard.size === 'standard' ? RiCheckLine : undefined}>{zh ? '标准' : 'Standard'}</Button>
          </div>
          <Slider label={zh ? '键盘不透明度' : 'Keyboard opacity'} thumbLabel={zh ? '键盘不透明度（%）' : 'Keyboard opacity (%)'} minValue={10} maxValue={100} step={5} value={draftKeyboard.opacity} formatValue={value => `${value}%`} isDisabled={saving} onChange={value => setDraftKeyboard(previous => ({...previous, opacity: value}))}/>
        </>}
      </section>
      <section className="flex flex-col gap-2"><h3 className="text-body-medium text-text-primary">{zh ? '配色主题' : 'Color theme'}</h3>
        <div className="terminal-settings-themes">{Object.entries(BUILTIN_THEMES).map(([name, theme]) => <Button key={name} variant="secondary" disabled={saving} aria-pressed={draft.theme === name} onClick={() => setDraft(value => ({...value, theme: name}))} trailingIcon={draft.theme === name ? RiCheckLine : undefined}>
          <span className="terminal-settings-swatch" style={{background: theme.background, color: theme.foreground}}>Aa</span>{themeLabel(name, locale)}
        </Button>)}</div>
      </section>
      <section className="flex flex-col gap-2"><Input label={zh ? '文字大小（8–48px）' : 'Text size (8–48px)'} aria-label={zh ? '文字大小（px）' : 'Text size (px)'} type="number" inputMode="numeric" isDisabled={saving} value={String(draft.fontSize)} onChange={value => setDraft(previous => ({...previous, fontSize: Number(value)}))}/>
        <div className="flex flex-wrap gap-2">{FONT_SIZES.map(size => <Button key={size} size="small" variant="secondary" disabled={saving} aria-pressed={draft.fontSize === size} onClick={() => setDraft(value => ({...value, fontSize: size}))}>{size}px</Button>)}</div>
      </section>
      <section className="flex flex-col gap-2"><h3 className="text-body-medium text-text-primary">{zh ? '字体' : 'Font family'}</h3>
        {FONT_FAMILIES.map(font => {const state = fontState(font.id); return <Button key={font.id} className="terminal-settings-font" variant="secondary" disabled={state === 'unavailable' || state === 'loading' || saving} aria-pressed={draft.fontId === font.id} trailingIcon={draft.fontId === font.id ? RiCheckLine : undefined} onClick={() => void selectFont(font.id)}>
          <span>{font.name}</span><span className="text-caption-1-regular text-text-tertiary">{labels[state]}</span>
        </Button>;})}
      </section>
      <section className="flex flex-col gap-2"><h3 className="text-body-medium text-text-primary">{zh ? '预览' : 'Preview'}</h3>
        {previewReady && <TerminalPreview settings={draft} locale={locale}/>}
      </section>
    </div></ModalBody>
    <ModalFooter><Button variant="ghost" disabled={saving} onClick={() => {setDraft(DEFAULT_SETTINGS); setDraftSwipe(defaultTabSwipe); setDraftKeyboard({mode: DEFAULT_KEYBOARD_PREFS.mode, opacity: DEFAULT_KEYBOARD_PREFS.opacity, size: DEFAULT_KEYBOARD_PREFS.size}); void selectFont(DEFAULT_SETTINGS.fontId);}}>{zh ? '恢复默认' : 'Restore defaults'}</Button><Button variant="secondary" disabled={saving} onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button><Button disabled={saving || loading || !!pendingFont || !validSettings(draft)} aria-busy={saving || undefined} onClick={() => void save()}>{saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存并应用' : 'Save and apply')}</Button></ModalFooter>
  </Modal>;
}
