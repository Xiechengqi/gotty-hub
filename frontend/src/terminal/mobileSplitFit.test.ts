import {afterEach, expect, it, vi} from 'vitest';
import {mobileSplitFit} from './mobileSplitFit';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const landscape = {matches: true};
  vi.stubGlobal('matchMedia', () => landscape);
  vi.stubGlobal('devicePixelRatio', 3);
  const host = document.createElement('div');
  const screen = host.appendChild(document.createElement('div'));
  screen.className = 'xterm-screen';
  const view = {width: 844, rows: 24, glyphWidth: 25};
  const term = {cols: 60, options: {letterSpacing: 0}};
  const cell = () => (view.glyphWidth + term.options.letterSpacing) / window.devicePixelRatio;
  Object.defineProperty(host, 'clientWidth', {get: () => view.width});
  Object.defineProperty(screen, 'clientWidth', {get: () => Math.round(term.cols * cell())});
  const fit = {proposeDimensions: () => ({cols: Math.floor((view.width - 14) / cell()), rows: view.rows})};
  return {landscape, view, screen, term, ...mobileSplitFit(term, fit, host)};
}

it('fills a phone split without feeding wider cells back into repeated viewport reports', () => {
  const {measure, term, screen, view} = fixture();
  expect(measure(true)).toEqual({cols: 99, rows: 24});
  expect(screen.clientWidth).toBe(840);
  expect(screen.style.marginInline).toBe('auto');
  view.rows = 21;
  expect(measure(true)).toEqual({cols: 99, rows: 21});
  expect(term.options.letterSpacing).toBe(17);
  view.width = 812;
  expect(measure(true)?.cols).toBe(95);
  expect(screen.clientWidth).toBe(800);
  view.glyphWidth = 30;
  expect(measure(true)?.cols).toBe(79);
  expect(term.options.letterSpacing).toBe(10);
});

it('restores natural spacing outside landscape desktop splits and never compresses wide grids', () => {
  const {landscape, measure, screen, term, reset} = fixture();
  measure(false);
  expect(screen.clientWidth).toBe(500);
  measure(true);
  landscape.matches = false;
  measure(true);
  expect(screen.clientWidth).toBe(500);
  expect(screen.style.marginInline).toBe('');
  landscape.matches = true;
  measure(true);
  measure(false);
  expect(term.options.letterSpacing).toBe(0);
  measure(true);
  reset();
  term.cols = 137;
  expect(measure(true)?.cols).toBe(99);
  expect(term.options.letterSpacing).toBe(0);
  expect(screen.clientWidth).toBe(1142);
});
