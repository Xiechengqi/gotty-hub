// Browser media playback (gotty-play) through the full hub relay chain:
// shell -> gotty -> hub gateway -> browser terminal-core. Uses the real
// helper script and the real token injection, asserting the confirmation
// dialog, blob-URL image rendering (validates the media CSP), multi-chunk
// windowed transfer, and token rejection.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({page, hub, ids, wait, sleep, dir, report}) => {
  const slot = '.terminal-slot:not([hidden])';
  const type = async text => {
    await page.bringToFront();
    await page.locator(`${slot} .xterm-helper-textarea`).first().focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  const png = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex');
  const tiny = path.join(dir, 'tiny.png');
  fs.writeFileSync(tiny, png);
  const big = path.join(dir, 'big.bin');
  fs.writeFileSync(big, Buffer.alloc(3 * 1024 * 1024, 5));

  const gotty = process.env.GOTTY_BINARY;
  assert(gotty, 'GOTTY_BINARY required for the real helper script');

  // Install the real helper into the shell, then use it like a user would.
  await type(`eval "$(${gotty} --print-media-helper)"`);
  await sleep(300);
  await type(`gotty-play '${tiny}'`);

  const dialog = page.locator(`${slot} .gotty-media-dialog`);
  await wait(async () => await dialog.count() > 0, 'confirm dialog through hub relay', 15000);
  const text = await dialog.textContent();
  assert(text.includes(tiny), `real path shown: ${text}`);
  assert(text.includes('image/png'), `sniffed mime shown: ${text}`);

  await dialog.locator('button.primary').click();
  const stage = page.locator(`${slot} .gotty-media-stage`);
  await wait(async () => await stage.count() > 0, 'player stage appears', 15000);
  // The blob: URL proves CSP allows blob media and the transfer reassembled.
  const src = await stage.locator('img').getAttribute('src');
  assert(src && src.startsWith('blob:'), `blob image source: ${src}`);
  await page.keyboard.press('Escape');
  await wait(async () => await stage.count() === 0, 'overlay closes');

  // Multi-chunk transfer through the relay; unplayable mime offers Download.
  await type(`gotty-play '${big}'`);
  await wait(async () => await dialog.count() > 0, 'big file dialog', 15000);
  const dl = dialog.locator('button', {hasText: 'Download'});
  await wait(async () => await dl.count() > 0, 'download fallback offered', 10000);
  await dl.click();
  await wait(async () => {
    return await page.locator(`${slot} .gotty-media-dialog`).count() === 0;
  }, 'download completes and dismisses', 20000);

  // Forged token: craft a trigger without the shell token, must never open.
  const forged = Buffer.from(JSON.stringify({v: 1, app: 'gotty-media', id: 'forged-1', path: tiny, token: 'wrong'})).toString('base64url');
  await type(`printf '\\033]5399;${forged}\\007'`);
  await sleep(2500);
  assert.equal(await dialog.count(), 0, 'forged token opened a dialog');

  report('media', {
    helperInstall: true, dialogThroughHub: true, realPathAndMime: true,
    blobImageCsp: true, multiChunkDownload: true, forgedTokenRejected: true,
  });
};
