// Run with WORKSPACE_SUITE=files against disposable Hub and GoTTY processes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {randomBytes} = require('node:crypto');
const path = require('node:path');

module.exports = async ({page, browser, hub, ids, api, wait, dir, report, installInspection, errors}) => {
  const root = path.join(dir, 'files-1');
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data);
  const payload = Buffer.from(Array.from({length: 768 * 1024 + 37}, (_, i) => i % 251));
  write('download.bin', payload);
  const wav = Buffer.alloc(320044);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  write('sound.wav', wav);
  const media = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const recorder = new MediaRecorder(canvas.captureStream(20), {mimeType:'video/webm'});
    const data = new Promise(resolve => recorder.ondataavailable = async e => resolve(Array.from(new Uint8Array(await e.data.arrayBuffer()))));
    recorder.start();
    for (let i = 0; i < 12; ++i) {
      ctx.fillRect(i * 5, 0, 4, 100);
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    recorder.stop();
    return {video:await data, png:canvas.toDataURL().split(',')[1]};
  });
  write('video.webm', Buffer.from(media.video));
  write('图 像.png', Buffer.from(media.png, 'base64'));

  const slot = '.terminal-slot:not([hidden])';
  const button = target => target.locator(slot + ' .terminal-toolbar .terminal-browse-control');
  const dialog = target => target.locator('dialog.gfb[open]');
  const choose = (name, target = page) => dialog(target).locator('[data-path="' + name + '"]').click();
  const switchTo = i => page.locator('.session-tab[data-instance-id="' + ids[i] + '"] .tab-trigger').click();
  async function checkToolbar(target) {
    await button(target).waitFor();
    assert.equal(await target.locator(slot + ' .file-browser-btn').count(), 0, 'duplicate standalone button');
    const controls = await target.locator(slot+' .terminal-toolbar .terminal-control').evaluateAll(nodes => nodes.map(el => {
      const {x,y,width,height} = el.getBoundingClientRect();
      return {name:el.getAttribute('aria-label'),x,y,width,height};
    }));
    for (const [index,a] of controls.entries()) {
      for (const b of controls.slice(index+1)) {
        assert(a.x+a.width<=b.x || b.x+b.width<=a.x || a.y+a.height<=b.y || b.y+b.height<=a.y,
          'toolbar overlap: '+JSON.stringify([a,b]));
      }
    }
  }
  await checkToolbar(page);
  await page.screenshot({path:path.join(dir,'file-toolbar.png')});
  await button(page).click();
  // No explicit file write or delete flags on the disposable device.
  const temp = 'default-actions';
  const folder = dialog(page).locator('[data-path="'+temp+'"]');
  await dialog(page).locator('[data-path="图 像.png"]').waitFor();
  await dialog(page).getByRole('button',{name:/^(Actions|操作)$/}).click();
  page.once('dialog',d=>d.accept(temp));
  await dialog(page).getByText(/New folder…|新建文件夹…/).click();
  await folder.click({button:'right'});
  assert(fs.statSync(path.join(root,temp)).isDirectory());
  page.once('dialog',d=>d.accept());
  await dialog(page).getByText(/Delete…|删除…/).click();
  await folder.waitFor({state:'detached'});
  assert(!fs.existsSync(path.join(root,temp)));
  report('defaultActions',{mkdir:true,delete:true});
  await choose('图 像.png');
  await dialog(page).locator('img').evaluate(img => img.decode());
  await page.keyboard.press('Space');
  await page.locator('dialog.gfb.quick').waitFor();
  await page.keyboard.press('Escape');
  await dialog(page).locator('img').waitFor();
  for (const [file,kind] of [['sound.wav','audio'],['video.webm','video']]) {
    await choose(file);
    const player = dialog(page).locator(kind);
    await player.waitFor();
    await wait(() => player.evaluate(el => el.currentTime>0 && !el.error), file+' playback');
  }
  const largeSize = 540 * 1024 * 1024;
  wav.writeUInt32LE(largeSize-8,4);
  wav.writeUInt32LE(largeSize-44,40);
  write('large.wav',wav);
  fs.truncateSync(path.join(root,'large.wav'),largeSize);
  await dialog(page).getByLabel(/Refresh|刷新/).first().click();
  await choose('large.wav');
  const audio=dialog(page).locator('audio');
  await wait(()=>audio.evaluate(el=>el.duration>16000),'large WAV metadata');
  const source=await audio.getAttribute('src');
  assert(source.includes('/api/v1/file?key='));
  await audio.evaluate(el=>{el.currentTime=16000});
  await wait(()=>audio.evaluate(el=>el.currentTime>16000 && !el.seeking),'large WAV seek');
  const part=await page.request.get(source,{headers:{Range:'bytes=1-3'}});
  assert.equal(part.status(),206);
  assert.equal((await part.body()).toString(),'IFF');
  assert.equal((await page.request.get(source,{headers:{Range:'bytes=9999999999-'}})).status(),416);
  const other=await browser.newContext();
  assert.equal((await other.request.get(source)).status(),401);
  const signup = await other.request.post(hub+"/api/v1/auth/register",{data:{username:"range-review",password:"range-review-test-123"}});
  assert(signup.ok());
  assert.equal((await other.request.get(source)).status(),404);
  await other.close();
  await choose('download.bin');
  await dialog(page).getByText(/No preview available|无法预览/).waitFor();
  assert.equal((await page.request.get(source)).status(),404);
  report('range',{largeSize,seek:true,expired:true});
  const download = page.waitForEvent('download');
  await dialog(page).getByRole('button',{name:/Download selected file|下载所选文件/}).click();
  const result = await download;
  assert.equal(result.suggestedFilename(),'download.bin');
  assert(fs.readFileSync(await result.path()).equals(payload),'download bytes');
  await page.keyboard.press('Escape');
  for (const i of [1,0]) {
    await switchTo(i);
    await button(page).click();
    await choose('instance.txt');
    await dialog(page).getByText('instance '+(i+1),{exact:true}).waitFor();
    await page.keyboard.press('Escape');
  }
  // A native dialog lives outside React. Losing its socket must close it,
  // and reconnecting must create just one button for the new session.
  await button(page).click();
  await choose('instance.txt');
  await page.evaluate(id=>window.reviewSockets.find(ws=>ws.readyState===1 && ws.url.includes(id)).close(), ids[0]);
  await dialog(page).waitFor({state:'detached'});
  await checkToolbar(page);
  await button(page).click();
  await choose('instance.txt');
  await dialog(page).getByText('instance 1',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await switchTo(2);
  await wait(()=>page.locator(slot+' .terminal-clear-control').isEnabled(),'disabled device ready');
  assert.equal(await button(page).count(),0);
  report('browse', {image:true,audio:true,video:true,download:payload.length,isolatedRoots:true,reconnect:true,disabledHidden:true});

  const layout = await api('/me/workspace');
  const group = 'split-' + randomBytes(16).toString('hex');
  await api('/me/workspace', {
    revision: layout.revision, writeId: randomBytes(16).toString('hex'),
    units: [{id:group, members:ids.slice(0,2)}, ...layout.units.filter(u=>!ids.slice(0,2).includes(u.id))],
  }, 'PUT');
  await page.locator('.session-tab[data-tab-id="'+group+'"] .tab-trigger').click();
  for (const i of [0,1]) {
    const pane = page.locator(slot+'[data-instance-id="'+ids[i]+'"]');
    await pane.locator('.terminal-browse-control').click();
    await choose('instance.txt');
    await dialog(page).getByText('instance '+(i+1),{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await wait(()=>pane.locator('.xterm-helper-textarea').evaluate(el=>el===document.activeElement),'focus returned to opening pane');
  }
  report('split',{separateDirectories:true,restoreFocus:true});

  for (const role of ['operator','observer']) {
    const member = await browser.newContext({viewport:{width:375,height:720},hasTouch:true,isMobile:true});
    await member.addInitScript(installInspection);
    const username = 'files-'+role;
    const registration = await member.request.post(hub+'/api/v1/auth/register',{data:{username,password:'file-browser-test-123'}});
    assert(registration.ok());
    await api('/instances/'+ids[0]+'/grants',{username,role},'PUT');
    const target = await member.newPage();
    target.on('pageerror',e=>errors.push(e.stack));
    await target.goto(hub,{waitUntil:'domcontentloaded'});
    await wait(()=>target.evaluate(()=>window.reviewSnapshot()?.text.includes('bash-')),'connected '+role);
    if (role==='operator') {
      await checkToolbar(target);
      await button(target).tap();
      await choose('图 像.png',target);
      await dialog(target).locator('img').evaluate(img=>img.decode());
      assert(!await dialog(target).locator('nav').isVisible());
      await target.screenshot({path:path.join(dir,'mobile-preview.png')});
      await dialog(target).getByLabel(/Show files|返回列表/).tap();
      await dialog(target).locator('nav').waitFor();
      await dialog(target).getByLabel(/Close file browser|关闭文件浏览器/).tap();
      await dialog(target).waitFor({state:'detached'});
    } else {
      assert.equal(await button(target).count(),0);
      const code = await target.evaluate(id=>new Promise(resolve=>{
        const ws=window.reviewSockets.find(s=>s.url.includes(id)&&s.readyState===1);
        ws.addEventListener('close',e=>resolve(e.code),{once:true});
        ws.send('6'+JSON.stringify({v:1,op:'cwd',id:'observer'}));
        setTimeout(()=>resolve(0),5000);
      }),ids[0]);
      assert.equal(code,1008,'observer file control must be blocked by Hub');
    }
    await member.close();
  }
  report('permissions',{mobileOperator:true,observerHidden:true,observerDenied:true});
};
