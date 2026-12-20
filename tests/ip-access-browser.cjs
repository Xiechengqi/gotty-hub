// Browser-level proof of the passwordless boot flow. A small forwarding
// proxy annotates requests with X-Forwarded-For exactly like a production
// reverse proxy, because direct loopback browsers intentionally resolve no
// client address. Run manually:
//   HUB_BINARY=$(pwd)/target/debug/gotty-hub CHROMIUM_EXECUTABLE=/usr/bin/google-chrome node tests/ip-access-browser.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const {spawn} = require('node:child_process');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || '../frontend/node_modules/playwright-core');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ip-access-'));
const children = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const adminPassword = 'ip access browser test password';
async function port() {
  return new Promise(resolve => {const socket = net.createServer(); socket.listen(0, '127.0.0.1', () => {const p = socket.address().port; socket.close(() => resolve(p));});});
}
async function wait(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout; let last;
  while (Date.now() < deadline) {try {if (await fn()) return true;} catch (error) {last = error;} await sleep(80);}
  throw Error(`${label}: ${last?.message || 'timed out'}`);
}
const step = name => console.error('[step]', name);
(async () => {
  assert(process.env.HUB_BINARY, 'Set HUB_BINARY to an isolated test binary');
  const hp = await port(), pp = await port();
  const hub = `http://127.0.0.1:${hp}`, front = `http://127.0.0.1:${pp}`;
  const fd = fs.openSync(path.join(dir, 'hub.log'), 'a');
  children.push(spawn(process.env.HUB_BINARY, ['serve'], {
    cwd: dir, detached: true, stdio: ['ignore', fd, fd],
    env: {...process.env, HUB_HOME: path.join(dir, 'home'), HUB_DATABASE: `sqlite://${dir}/hub.db?mode=rwc`, HUB_LISTEN: `127.0.0.1:${hp}`, HUB_PASSWORD: adminPassword},
  }));
  fs.closeSync(fd);
  await wait(async () => (await fetch(`${hub}/healthz`)).ok, 'Hub startup');

  // The forwarding layer annotates every request like nginx would; streaming
  // responses pipe through so the events channel keeps working.
  let unavailableUntil = 0, disconnectEvents, streams = 0;
  const proxy = http.createServer((req, res) => {
    if (Date.now() < unavailableUntil && req.url === '/api/v1/me') {
      res.writeHead(502); res.end(); return;
    }
    const upstream = http.request({host: '127.0.0.1', port: hp, path: req.url, method: req.method,
      headers: {...req.headers, host: `127.0.0.1:${pp}`, 'x-forwarded-for': '127.0.0.1'}}, up => {
      res.writeHead(up.statusCode, up.headers); up.pipe(res);
      if (req.url === '/api/v1/events') {
        streams++;
        disconnectEvents = () => {unavailableUntil = Date.now() + 1000; res.end(); up.destroy();};
        up.on('end', () => {unavailableUntil = Date.now() + 1800;});
        res.on('close', () => up.destroy());
      }
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise(resolve => proxy.listen(pp, '127.0.0.1', resolve));

  // Admin provisions the rule covering the proxied client address.
  const login = await fetch(`${hub}/api/v1/auth/password/login`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({username: 'admin', password: adminPassword})});
  assert.equal(login.status, 200, 'admin login');
  const csrf = (await login.json()).csrf;
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const provision = await fetch(`${hub}/api/v1/admin/ip-rules`, {method: 'POST', headers: {'content-type': 'application/json', cookie, 'x-csrf-token': csrf}, body: JSON.stringify({cidr: '127.0.0.1', username: 'admin'})});
  assert.equal(provision.status, 200, 'rule provisioning');

  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox']});
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    let loads = 0, loginShown = false;
    page.on('domcontentloaded', () => {loads++;});
    await page.exposeFunction('recordLogin', () => {loginShown = true;});
    await page.addInitScript(() => {
      localStorage.setItem('gotty-hub.locale','zh-CN');
      new MutationObserver(() => {
        if(document.querySelector('.auth-overlay')) window.recordLogin();
      }).observe(document,{subtree:true,childList:true});
    });
    const me = () => page.evaluate(async () => (await fetch('/api/v1/me')).status);
    const modalVisible = () => page.evaluate(() => !!document.querySelector('.auth-overlay'));

    // Opening the page through the whitelisted network enters without any
    // login interaction and never renders the login modal.
    await page.goto(front, {waitUntil: "load"});
    step('boot goto done');
    await wait(async () => (await me()) === 200 && !(await modalVisible()), 'passwordless entry without a login modal');
    step('passwordless entry confirmed');

    await wait(() => streams === 1, 'event stream');
    disconnectEvents();
    await wait(() => streams === 2, 'reconnect after proxy outage');
    assert.equal(loads,1,'transient interruption reloaded the page');
    assert(!loginShown,'transient interruption displayed a login window');

    // Restart through the actual console. A reverse proxy can keep serving
    // 502s after exec, even when the new process already accepts connections.
    const boot = () => page.evaluate(async () => (await (await fetch('/api/v1/me')).json()).boot_id);
    const previous = await boot();
    assert(previous);
    const click = name => page.getByRole('button',{name,exact:true}).click({timeout:8000});
    await click('设置'); await click('控制台'); await click('升级与重启');
    await click('重启系统'); await click('确认');
    await wait(async () => loads === 2 && await me() === 200 && await boot() !== previous, 'automatic refresh after restart');
    await sleep(1800);
    assert.equal(loads,2,'reloaded exactly once');
    assert(!loginShown,'restart displayed a login window');
    assert(!await modalVisible());
    step('restart refreshed the passwordless workspace');

    // A direct-loopback browser (no forwarding proxy) resolves no client
    // address, so even though a rule covers 127.0.0.1 the modal appears;
    // this documents the fail-closed behavior operators must expect.
    const direct = await context.newPage();
    await direct.goto(hub, {waitUntil: "load"});
    step('direct goto done');
    await wait(async () => direct.evaluate(() => !!document.querySelector('.auth-overlay')), 'direct modal');
    assert.equal(await direct.evaluate(async () => (await fetch('/api/v1/me')).status), 401);
    await direct.close();

    // Signing out must stick: after reload the modal reappears instead of an
    // instant silent re-entry, and the manual passwordless button offers the
    // way back in.
    await page.evaluate(async () => {
      const account = await (await fetch('/api/v1/me')).json();
      await fetch('/api/v1/auth/logout', {method: 'POST', headers: {'content-type': 'application/json', 'x-csrf-token': account.csrf}, body: '{}'});
    });
    await wait(async () => modalVisible(), 'session revocation opens login without reload');
    await page.reload({waitUntil: "load"});
    step('reload done');
    await wait(async () => modalVisible(), 'login modal after sign-out');
    assert.equal(await me(), 401, 'suppression keeps the user signed out');
    const ipButton = page.getByRole('button', {name: /免密进入|Continue without password/});
    await ipButton.waitFor({state: 'visible', timeout: 10000});
    await ipButton.click();
    step('ip button clicked');
    await wait(async () => (await me()) === 200, 'manual passwordless re-entry');
    await wait(async () => !(await modalVisible()), 'modal closes after manual entry');
    console.log('PASS browser boot auto-login, direct-loopback fail-closed modal, sign-out suppression and manual passwordless re-entry');
  } finally {
    proxy.close();
    await browser.close();
  }
})().catch(error => {console.error(error); process.exitCode = 1;})
 .finally(() => {for (const child of children) {try {process.kill(-child.pid, 'SIGTERM');} catch {}}});
