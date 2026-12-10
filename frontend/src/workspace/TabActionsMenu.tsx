import {useEffect, useRef, type CSSProperties, type ReactNode} from 'react';
import {RiRefreshLine, RiShutDownLine, RiDeleteBinLine} from '@remixicon/react';
import {Dropdown, DropdownPopover, DropdownTrigger} from '@/components/base/dropdown/dropdown';
import {Button} from '@/components/base/buttons/button';
import {ScrollFade, useScrollFade} from '@/components/foundations/scroll-fade/scroll-fade';
import type {TerminalActions} from '../terminal/Terminal';
import {translate, type Locale} from '../i18n';
import type {PaneInstance} from './WorkspaceControls';

const TOUCH_TAP_MS = 450;
const TOUCH_TAP_DISTANCE = 20;
const TOUCH_TAP_SCROLL = 8;
const TOUCH_TAP_CLICK_WAIT = 50;
type TouchTap = {
  identifier: number; x: number; y: number; at: number; maxX: number; maxY: number;
  wasSelected: boolean; strip: HTMLElement | null; scrollLeft: number; canceled: boolean;
};

export function TabActionsMenu({label, controls, locale, open, selected, dragging, surfaceStyle, onOpenChange, onSelect, children, content}: {
  label: string; controls: string; locale: Locale; open: boolean; selected: boolean; dragging: boolean; surfaceStyle: CSSProperties;
  onOpenChange: (value: boolean) => void; onSelect: (focus: boolean) => void; children: ReactNode;
  content: (run: (action: () => void) => void) => ReactNode;
}) {
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  const fade = useScrollFade();
  const selectedAtTouchStart = useRef(false);
  const touchTap = useRef<TouchTap | undefined>(undefined);
  const pressSequence = useRef(0);
  const touchTapTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {if (open) fade.reset();}, [open, fade.reset]);
  useEffect(() => () => clearTimeout(touchTapTimer.current), []);
  const run = (action: () => void) => {onOpenChange(false); action();};
  const showMenu = () => {if (!dragging) {onSelect(false); onOpenChange(true);}};
  const activate = (touch: boolean, wasSelected = false) => {
    pressSequence.current++;
    if (dragging) return;
    if (touch && wasSelected) showMenu();
    else {onOpenChange(false); onSelect(true);}
  };
  const touchStart = (event: React.TouchEvent<HTMLButtonElement>) => {
    if (event.touches.length !== 1) {touchTap.current = undefined; return;}
    const point = event.touches[0], strip = event.currentTarget.closest<HTMLElement>('.session-tabs-scroll');
    touchTap.current = {identifier: point.identifier, x: point.clientX, y: point.clientY, at: performance.now(), maxX: 0, maxY: 0,
      wasSelected: selected, strip, scrollLeft: strip?.scrollLeft ?? 0, canceled: false};
  };
  const touchMove = (event: React.TouchEvent<HTMLButtonElement>) => {
    const tap = touchTap.current;
    if (!tap) return;
    const point = Array.from(event.touches).find(value => value.identifier === tap.identifier);
    if (!point || event.touches.length !== 1) {touchTap.current = undefined; return;}
    tap.maxX = Math.max(tap.maxX, Math.abs(point.clientX - tap.x));
    tap.maxY = Math.max(tap.maxY, Math.abs(point.clientY - tap.y));
  };
  const touchPointerCancel = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch' && touchTap.current) touchTap.current.canceled = true;
  };
  const touchFinish = (event: React.TouchEvent<HTMLButtonElement>) => {
    const tap = touchTap.current;
    if (!tap) return;
    const point = Array.from(event.changedTouches).find(value => value.identifier === tap.identifier);
    touchTap.current = undefined;
    if (!point || event.touches.length) return;
    tap.maxX = Math.max(tap.maxX, Math.abs(point.clientX - tap.x));
    tap.maxY = Math.max(tap.maxY, Math.abs(point.clientY - tap.y));
    const trigger = event.currentTarget, bounds = trigger.getBoundingClientRect();
    const inside = point.clientX >= bounds.left - 1 && point.clientX <= bounds.right + 1
      && point.clientY >= bounds.top - 1 && point.clientY <= bounds.bottom + 1;
    const scrollDelta = tap.strip ? Math.abs(tap.strip.scrollLeft - tap.scrollLeft) : 0;
    if (!tap.canceled || !inside || performance.now() - tap.at > TOUCH_TAP_MS || tap.maxX > TOUCH_TAP_DISTANCE || tap.maxY > TOUCH_TAP_DISTANCE || scrollDelta > TOUCH_TAP_SCROLL) return;
    // Chromium can cancel the press for a small pan even when that pan barely
    // scrolls the strip. If no real click follows, finish the tap here instead.
    const sequence = pressSequence.current;
    clearTimeout(touchTapTimer.current);
    touchTapTimer.current = setTimeout(() => {
      if (pressSequence.current !== sequence || !trigger.isConnected) return;
      if (tap.strip) tap.strip.scrollLeft = tap.scrollLeft;
      activate(true, tap.wasSelected);
    }, TOUCH_TAP_CLICK_WAIT);
  };
  return <Dropdown isOpen={open} onOpenChange={value => {if (!value) onOpenChange(false);}}>
    <DropdownTrigger className="quiet-button tab-trigger" aria-label={t('switchInstance') + ' · ' + label}
      aria-description={t('tabGestureHint')} aria-current={selected ? 'page' : undefined}
      aria-controls={controls} aria-keyshortcuts="Shift+F10"
      onPressStart={event => {if (event.pointerType === 'touch') selectedAtTouchStart.current = selected;}}
      onPress={event => activate(event.pointerType === 'touch', selectedAtTouchStart.current)}
      onPointerCancelCapture={touchPointerCancel}
      onTouchStartCapture={touchStart}
      onTouchMoveCapture={touchMove}
      onTouchEndCapture={touchFinish}
      onTouchCancelCapture={() => {touchTap.current = undefined;}}
      onContextMenu={event => {event.preventDefault(); if (!dragging) event.currentTarget.focus({preventScroll: true}); showMenu();}}
      onKeyDown={event => {
        if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey || event.key === 'ArrowDown') {
          event.preventDefault();
          showMenu();
        }
      }}>
      {children}
    </DropdownTrigger>
    <DropdownPopover aria-label={t('terminalActions') + ' · ' + label} className="tab-actions-menu workspace-surface" style={surfaceStyle} placement="bottom start">
      <div className="tab-menu-heading text-body-2-semibold" dir="auto">{label}</div>
      <div className="relative min-h-0">
        <div className="tab-menu-scroll" onScroll={fade.onScroll}>{open && content(run)}</div>
        <ScrollFade progress={fade.progress}/>
      </div>
    </DropdownPopover>
  </Dropdown>;
}

export function InstanceActions({instance, locale, actions, run, onFocus, onDelete, children}: {
  instance: PaneInstance; locale: Locale; actions?: TerminalActions; run: (action: () => void) => void;
  onFocus: () => void; onDelete: () => void; children?: ReactNode;
}) {
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  return <>
    <Button className="quiet-button tab-menu-item" variant="ghost" leadingIcon={RiRefreshLine} disabled={!actions}
      onClick={() => run(() => {actions?.refresh(); onFocus();})}>{t('refreshTerminal')}</Button>
    {children}
    {actions?.restartAvailable && <Button className="quiet-button tab-menu-item tab-menu-danger" variant="ghost" leadingIcon={RiShutDownLine}
      disabled={!actions.canRestart} onClick={() => run(() => actions.restart())}>{t('restartTerminal')}</Button>}
    {instance.owner && <Button className="quiet-button tab-menu-item tab-menu-danger" variant="ghost" leadingIcon={RiDeleteBinLine}
      onClick={() => run(onDelete)}>{t('deleteInstance')}</Button>}
  </>;
}
