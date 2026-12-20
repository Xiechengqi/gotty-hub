// Real Chromium touch input; run only in the authorized disposable harness.
const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function touchSwipeRegression({page: desktop, context, browser, hub, wait, sleep, dir, report, installInspection, errors}) {
  const mobile = await browser.newContext({viewport: {width: 375, height: 844}, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'});
  try {
    await mobile.addCookies(await context.cookies());
    await mobile.addInitScript(installInspection);
    const page = await mobile.newPage(); page.on('pageerror', error => errors.push(error.stack));
    const cdp = await mobile.newCDPSession(page);
    await page.goto(hub, {waitUntil: 'domcontentloaded'});
    await wait(() => page.evaluate(() => document.documentElement.dataset.hubTabSwipe === 'true'), 'touch default enabled');
    const order = () => page.locator('.session-tab').evaluateAll(nodes => nodes.map(node => node.dataset.instanceId));
    const ids = await order(), active = () => page.locator('.session-tab.selected').getAttribute('data-instance-id');
    const tab = id => page.locator(`.session-tab[data-instance-id="${id}"] .tab-trigger`);
    const select = async id => {if (await active() !== id) await tab(id).tap();};
    const host = () => page.locator('.terminal-slot:not([hidden]) .xterm-host');
    async function start(x, y) {await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x, y, id: 1}]});}
    async function move(x, y) {await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x, y, id: 1}]});}
    async function end() {await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});}
    async function swipe(x, y, dx, dy = 0) {
      await start(x, y);
      for (let step = 1; step <= 5; step++) {await move(x + dx * step / 5, y + dy * step / 5); await sleep(16);}
      await end();
    }
    async function noisyTap(id, dx, dy, duration = 0) {
      const bounds = await tab(id).boundingBox();
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
      await start(x, y); const down = Date.now(); await sleep(16);
      await move(x + dx / 2, y + dy / 2); await sleep(16);
      await move(x + dx, y + dy);
      // CDP waits for frames during the moves. Count them toward the slow
      // tap's duration so the gesture stays below the long-press threshold.
      await sleep(Math.max(40, duration - (Date.now() - down)));
      await end();
    }
    await select(ids[0]);
    const strip = page.locator('.session-tabs-scroll');
    await wait(() => strip.evaluate(node => node.scrollWidth > node.clientWidth + 2), 'mobile tab strip overflow');
    const targetSize = await tab(ids[1]).boundingBox();
    assert(targetSize.width >= 64 && targetSize.height >= 44, `touch target too small: ${JSON.stringify(targetSize)}`);
    // Touching the tab row horizontally belongs to native strip scrolling. It
    // must never become tab navigation or suppress the eventual tap path.
    await swipe(240, 22, -150); await sleep(120);
    assert.equal(await active(), ids[0], 'tab strip swipe switched terminal');
    await wait(() => strip.evaluate(node => node.scrollLeft > 0), 'tab strip native horizontal scrolling');
    assert.deepEqual(await order(), ids, 'tab strip swipe reordered tabs');
    await swipe(240, 22, 150); await sleep(120);
    assert.equal(await active(), ids[0], 'reverse tab strip swipe switched terminal');
    // Stop the preceding swipe's inertia before measuring the tap targets.
    await strip.evaluate(node => {node.scrollLeft = 0;});
    // Forgiving tap recovery covers realistic finger jitter and a slower tap
    // that still finishes well before the long-press sorting delay.
    await noisyTap(ids[1], -16, 6); await wait(async () => await active() === ids[1], 'jittered tap switches');
    await noisyTap(ids[2], 15, -7, 300); await wait(async () => await active() === ids[2], 'slow tap switches');
    await tab(ids[2]).tap(); await page.locator('.tab-actions-menu').waitFor();
    await page.keyboard.press('Escape'); await page.locator('.tab-actions-menu').waitFor({state: 'hidden'});
    // A held finger continues to start sorting, not tab navigation.
    const from = await tab(ids[0]).boundingBox(), to = await tab(ids[3]).boundingBox();
    await start(from.x + from.width / 2, from.y + from.height / 2); await sleep(560);
    await wait(async () => await page.locator('[data-dragging=true]').count() === 1, 'touch long-press sorting');
    await move(to.x + to.width / 2, to.y + to.height / 2); await end();
    await wait(async () => (await order())[0] !== ids[0], 'touch reorder completed');
    await sleep(250); // Let the sort animation and its completed press settle.
    report('touchTabNavigation', {defaultEnabled: true, tapTarget: true, stripScrolls: true, stripDoesNotNavigate: true,
      jitteredTap: true, slowTap: true, menu: true, longPressSorting: true});

    await select(ids[2]);
    await wait(() => host().evaluate(node => node.scrollWidth > node.clientWidth + 2), 'mobile content overflow');
    await host().evaluate(node => {node.scrollLeft = 0;});
    await swipe(280, 220, -160); assert.equal(await active(), ids[2]);
    await wait(() => host().evaluate(node => node.scrollLeft > 0), 'native touch horizontal scrolling');
    await host().evaluate(node => {node.scrollLeft = node.scrollWidth;});
    await swipe(280, 220, -160); assert.equal(await active(), ids[2], 'overflow edge switched tab');
    // Give the mobile page its own fitting grid for content-area navigation.
    await desktop.close(); await page.setViewportSize({width: 900, height: 700});
    await wait(() => host().evaluate(node => {
      const id = node.closest('.terminal-slot').dataset.instanceId;
      const size = window.reviewSockets.find(s => s.readyState === 1 && s.url.includes(id))?.reviewResize;
      return size?.viewportWidth === 900 && JSON.parse(node.dataset.terminalGeometry).columns === size.columns
        && node.scrollWidth <= node.clientWidth + 2;
    }), 'fitting touch terminal', 15000);
    const ordered = await order(), index = ordered.indexOf(ids[2]);
    await swipe(400, 220, -160); await wait(async () => await active() === ordered[index + 1], 'touch terminal-area next');
    await swipe(200, 220, 160); await wait(async () => await active() === ids[2], 'touch terminal-area back');
    await swipe(400, 350, 0, -140); assert.equal(await active(), ids[2], 'vertical scroll switched terminal');
    // An open menu is captured at pointer-down and must block content-area navigation.
    await tab(ids[2]).tap(); await page.locator('.tab-actions-menu').waitFor();
    await swipe(400, 220, -160); assert.equal(await active(), ids[2], 'open menu allowed terminal-area switching');
    await page.keyboard.press('Escape'); await page.locator('.tab-actions-menu').waitFor({state: 'hidden'});
    // Wide tabs leave enough spatial tolerance for realistic tap jitter. The
    // recovered activation must still be a switch, never an accidental menu.
    await page.setViewportSize({width: 2400, height: 700});
    await sleep(300);
    const wideTarget = ordered.find(id => id !== ids[2]);
    const wide = await tab(wideTarget).boundingBox();
    assert(wide.y >= 0 && wide.y < 50 && wide.width > 120 && wide.height >= 44, 'wide touch target must be visible');
    await noisyTap(wideTarget, -16, 5); await wait(async () => await active() === wideTarget, 'jittered wide-tab tap');
    assert.equal(await page.locator('.tab-actions-menu').count(), 0);
    await page.screenshot({path: path.join(dir, 'touch-swipe.png')});
    // Both fingers are reserved for native pinch, even when added mid-swipe.
    const pinchActive = await active();
    await start(400, 220); await move(370, 220);
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: 370, y: 220, id: 1}, {x: 450, y: 240, id: 2}]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x: 300, y: 220, id: 1}, {x: 520, y: 240, id: 2}]});
    await end(); assert.equal(await active(), pinchActive, 'adding a finger switched terminal');
    await cdp.send('Emulation.setPageScaleFactor', {pageScaleFactor: 1});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: 350, y: 220, id: 1}, {x: 450, y: 240, id: 2}]});
    for (let i = 1; i <= 5; i++) {
      await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x: 350 - i * 15, y: 220, id: 1}, {x: 450 + i * 15, y: 240, id: 2}]}); await sleep(16);
    }
    await end(); assert.equal(await active(), pinchActive, 'native pinch switched terminal');
    await wait(() => page.evaluate(() => visualViewport.scale > 1), 'native pinch zoom');
    report('touchTerminalNavigation', {overflowScrolls: true, overflowEdge: true, fittingContent: true, menuBlocked: true,
      wideTabJitter: true, pinchZoom: true, verticalPreserved: true});
  } finally {await mobile.close();}
};
