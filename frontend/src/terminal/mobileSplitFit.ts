import type {FitAddon} from '@xterm/addon-fit';
import type {Terminal} from '@xterm/xterm';

// A phone viewing a desktop split must parse exactly the desktop's grid.
// Only redistribute spare horizontal pixels between the existing columns.
export function mobileSplitFit(term: Pick<Terminal, 'cols' | 'options'>, fit: Pick<FitAddon, 'proposeDimensions'>, host: HTMLElement) {
  const screen = host.querySelector<HTMLElement>('.xterm-screen');
  const landscape = window.matchMedia?.('(pointer: coarse) and (orientation: landscape)');
  let spaced: {width: number; drawn: number; dpr: number; capacity: number} | undefined;

  function reset() {
    if (!spaced || !screen) return;
    term.options.letterSpacing = 0;
    screen.style.marginInline = '';
    spaced = undefined;
  }

  function measure(desktopSplit: boolean) {
    const enabled = desktopSplit && landscape?.matches;
    if (spaced && (!enabled || !term.options.letterSpacing || spaced.width !== host.clientWidth
      || spaced.drawn !== screen?.clientWidth || spaced.dpr !== window.devicePixelRatio)) reset();
    const size = fit.proposeDimensions();
    if (!size || !enabled || !screen?.clientWidth) return size;

    // FitAddon includes letterSpacing. Keep reporting the unspaced capacity
    // on presence renewals without clearing and redrawing the glyph atlas.
    if (spaced) return {...size, cols: spaced.capacity};
    const width = host.clientWidth, dpr = window.devicePixelRatio;
    // Both xterm renderers round spacing to whole device pixels per cell.
    // Round down to keep the final column visible and split the remainder.
    const spacing = Math.floor((width - screen.clientWidth) * dpr / term.cols);
    if (spacing > 0) {
      term.options.letterSpacing = spacing;
      screen.style.marginInline = 'auto';
      spaced = {width, drawn: screen.clientWidth, dpr, capacity: size.cols};
    }
    return size;
  }

  return {measure, reset};
}
