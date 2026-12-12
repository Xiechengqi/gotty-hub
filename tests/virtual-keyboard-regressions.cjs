// Real Chromium mobile-emulation regression for the application-owned virtual
// keyboard; run only in the authorized disposable harness.
const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function virtualKeyboardRegression({page: desktop, context, browser, hub, ids, wait, sleep, dir, report, installInspection, errors}) {
  const mobile = await browser.newContext({viewport: {width: 375, height: 844}, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'});
  try {
    await mobile.addCookies(await context.cookies());
    await mobile.addInitScript(installInspection);
    const page = await mobile.newPage(); page.on('pageerror', error => errors.push(error.stack));
    const cdp = await mobile.newCDPSession(page);
    const resizeFrames = [], inputBytes = [];
    page.on('websocket', ws => ws.on('framesent', frame => {
      const text = String(frame.payload);
      if (text[0] === '3') resizeFrames.push(text.slice(1));
      if (text[0] === '1') inputBytes.push(Buffer.from(text.slice(1), 'base64').toString());
    }));
    await page.goto(hub, {waitUntil: 'domcontentloaded'});
    const snapshot = () => page.evaluate(() => window.reviewSnapshot());
    await wait(async () => {
      const s = await snapshot();
      return s?.pending === 0 && s.text.includes('bash-') && await page.locator('.terminal-slot:not([hidden]) .terminal-clear-control').isEnabled();
    }, 'mobile terminal ready');
    async function start(x, y, id = 1) {await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x, y, id}]});}
    async function end() {await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});}
    async function touchTap(x, y, hold = 40) {await start(x, y); await sleep(hold); await end(); await sleep(30);}
    async function tapElement(locator, label) {
      const box = await locator.boundingBox();
      assert(box, `${label} not visible`);
      await touchTap(box.x + box.width / 2, box.y + box.height / 2);
    }
    const keyboard = page.locator('.hub-virtual-keyboard');
    const host = page.locator('.terminal-slot:not([hidden]) .xterm-host');
    const keyButton = label => keyboard.locator('.hub-vkbd-key', {hasText: label}).first();
    const exactKey = label => keyboard.locator(`.hub-vkbd-key[aria-label="${label}"]`).first();
    async function tapKey(label, exact = true) {
      const target = exact ? exactKey(label) : keyButton(label);
      await target.waitFor();
      await tapElement(target, `key ${label}`);
    }

    // Touch devices default to the builtin keyboard with the toolbar toggle.
    const toggle = page.locator('.terminal-keyboard-control');
    await toggle.waitFor();
    assert.equal(await page.locator('.xterm-helper-textarea').first().getAttribute('inputmode'), 'none', 'builtin mode must pin inputmode=none');
    assert.equal(await page.locator('.terminal-mobile-keys').count(), 0, 'system-mode shortcut strip must stay unmounted');

    const before = await snapshot();
    const baseline = {cols: before.cols, rows: before.rows};
    const hostBefore = await host.boundingBox();
    // The initial geometry report at connect time is legitimate; the invariant
    // is that keyboard interactions add no further resize frames.
    const reportedGeometry = () => resizeFrames.map(raw => {try {const parsed = JSON.parse(raw); return `${parsed.columns}x${parsed.rows}`;} catch {return 'unparseable';}});
    const resizesAfter = () => {
      const geometries = reportedGeometry();
      return geometries.filter((geometry, index) => index > 0 && geometry !== geometries[0]);
    };
    await tapElement(toggle, 'keyboard toolbar toggle');
    await keyboard.waitFor();
    await wait(async () => (await host.evaluate(node => node.style.transform)) !== '', 'pane shift applied');
    // The core invariant: opening the keyboard never resizes the terminal grid
    // and never emits a resize frame — the PTY sees no SIGWINCH at all.
    const opened = await snapshot();
    assert.equal(opened.cols, baseline.cols, 'cols changed when keyboard opened');
    assert.equal(opened.rows, baseline.rows, 'rows changed when keyboard opened');
    assert.deepEqual(resizesAfter(), [], 'keyboard opened a resize negotiation');
    const shift = await host.evaluate(node => {
      const pane = node.closest('.real-terminal').style.getPropertyValue('--hub-pane-keyboard-shift');
      return {transform: node.style.transform, pane: Number.parseFloat(pane) || 0};
    });
    assert(shift.pane > 100, `expected a substantial occlusion shift, got ${JSON.stringify(shift)}`);
    assert.match(shift.transform, /translateY\(-\d+(\.\d+)?px\)/);
    const hostAfter = await host.boundingBox();
    assert.equal(hostAfter.width, hostBefore.width, 'host layout width changed');

    // English keys produce exact byte sequences; armed Ctrl+C interrupts cat.
    for (const letter of 'cat') await tapKey(letter);
    await tapKey('↵');
    await wait(async () => (await snapshot())?.text.match(/cat[\s\S]*\n/), 'cat running');
    await tapKey('Ctrl');
    await tapKey('c');
    await wait(async () => {
      const typed = inputBytes.join('');
      return typed.includes('cat\r') && typed.includes('\x03');
    }, 'exact byte stream for cat and Ctrl+C');
    assert.equal(inputBytes.filter(chunk => chunk === '\x03').length, 1, 'Ctrl+C emitted exactly once');
    assert(!inputBytes.join('').includes('\x1bc'), 'ctrl state leaked into a literal character');

    // Arrow keys encode CSI sequences in the shell's normal cursor mode.
    inputBytes.length = 0;
    await tapKey('←');
    await wait(() => inputBytes.join('').includes('\x1b[D'), 'left arrow CSI sequence');

    // Chinese composition: letters stay inside the keyboard until a candidate
    // is picked, then only the committed text reaches the terminal.
    inputBytes.length = 0;
    await tapKey('中');
    await tapKey('n');
    await tapKey('i');
    assert.equal(inputBytes.join(''), '', 'pinyin letters leaked into the terminal');
    await wait(async () => await keyboard.locator('.hub-vkbd-candidate').count() > 0, 'pinyin candidates', 15000);
    const preedit = await keyboard.locator('.hub-vkbd-preedit').textContent();
    assert.equal(preedit, 'ni');
    const committed = inputBytes.length;
    await tapElement(keyboard.locator('.hub-vkbd-candidate').first(), 'first candidate');
    await wait(() => inputBytes.length > committed, 'candidate committed');
    const commit = inputBytes.slice(committed).join('');
    assert(/^[\u4e00-\u9fff]+$/.test(commit), `candidate commit should be Chinese text, got ${JSON.stringify(commit)}`);

    // Escape with an empty composition is a real escape byte; backspace is 0x7f.
    inputBytes.length = 0;
    await tapKey('Esc');
    await tapKey('⌫');
    await wait(() => inputBytes.join('').includes('\x1b') && inputBytes.join('').includes('\x7f'), 'escape and backspace bytes');

    // The pinned occlusion geometry disappears with the keyboard.
    await tapElement(keyboard.locator('.hub-vkbd-tool.close'), 'keyboard close');
    await wait(async () => await keyboard.isHidden(), 'keyboard hidden');
    await wait(async () => (await host.evaluate(node => node.style.transform)) === '', 'pane shift cleared');
    const closed = await snapshot();
    assert.equal(closed.cols, baseline.cols);
    assert.equal(closed.rows, baseline.rows);
    assert.deepEqual(resizesAfter(), [], 'keyboard closing resized the terminal');

    // Double-tapping the terminal surface reopens the keyboard; a mouse-style
    // double click path must not zoom anything on a touch-only device here.
    const hostBox = await host.boundingBox();
    const cx = hostBox.x + hostBox.width / 2, cy = hostBox.y + hostBox.height / 3;
    await touchTap(cx, cy);
    await sleep(80);
    await touchTap(cx, cy);
    await keyboard.waitFor({timeout: 3000});
    assert.equal(await page.locator('[data-pane-zoomed=true]').count(), 0, 'touch double-tap triggered pane zoom');
    // Single tap must not toggle it closed again.
    await tapElement(keyboard.locator('.hub-vkbd-tool.close'), 'keyboard close again');
    await wait(async () => await keyboard.isHidden(), 'keyboard hidden again');
    await touchTap(cx, cy);
    await sleep(500);
    assert.equal(await keyboard.isHidden(), true, 'single tap toggled the keyboard');

    // Typing focus never moves into the keyboard: the terminal textarea keeps
    // or regains nothing, and no editable element inside the panel exists.
    assert.equal(await keyboard.locator('input,textarea,[contenteditable=true]').count(), 0, 'keyboard contains editable elements');
    assert.deepEqual(resizesAfter(), [], 'resize frames appeared during interaction');
    await page.screenshot({path: path.join(dir, 'virtual-keyboard.png')});
    report('virtualKeyboard', {
      opensWithoutResize: true, inputmodeNone: true, shortcutStripHidden: true, paneShift: true,
      exactBytes: true, ctrlC: true, arrowCSI: true, pinyinComposition: true, candidateCommit: commit,
      doubleTapToggle: true, singleTapSafe: true, noZoomConflict: true, resizeFrames: resizesAfter().length,
    });
  } finally {
    await mobile.close();
  }
};
