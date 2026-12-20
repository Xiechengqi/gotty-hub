// Manual Chromium regression with a desktop grid and a second, touch-only client.
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');

module.exports = async ({page,context,browser,hub,ids,devices,api,wait,sleep,report,installInspection,errors}) => {
  const members = ids.slice(0,6), id = members[1];
  const group = 'split-'+randomBytes(16).toString('hex');
  const original = await api('/me/workspace');
  await api('/me/workspace',{revision:original.revision,writeId:randomBytes(16).toString('hex'),
    units:[{id:group,members},...original.units.filter(unit=>!members.includes(unit.id))]},'PUT');
  await page.locator(`.session-tab[data-tab-id="${group}"] .tab-trigger`).click();
  await wait(async()=>await page.locator('.terminal-slot:not([hidden]) .xterm-screen').count()===6,'six desktop panes');
  const state = async () => (await fetch(devices[1].url+'/-/terminal-state')).json();
  await wait(async()=> (await state()).leaderDevice==='desktop','desktop elected');
  const desktop = await state();
  const landscape = {width:844,height:390};
  const phone = await browser.newContext({viewport:landscape,isMobile:true,hasTouch:true,deviceScaleFactor:3});
  try {
    await phone.addCookies(await context.cookies());
    await phone.addInitScript(installInspection);
    const mobile = await phone.newPage();
    mobile.on('pageerror',error=>errors.push(error.stack));
    await mobile.goto(hub,{waitUntil:'domcontentloaded'});
    await mobile.locator(`.session-tab[data-instance-id="${id}"] .tab-trigger`).click();
    const host = mobile.locator(`.terminal-slot[data-instance-id="${id}"] .xterm-host[data-terminal-presented=true]`);
    await host.waitFor();
    const dimensions = () => host.evaluate(el=>({
      width:el.clientWidth, scroll:el.scrollWidth, left:el.scrollLeft,
      scale:getComputedStyle(el.querySelector('.xterm')).transform,
      screen:el.querySelector('.xterm-screen').getBoundingClientRect().width,
      cols:JSON.parse(el.dataset.terminalGeometry).columns,
    }));
    const cdp = await phone.newCDPSession(mobile);
    async function pan(toRight) {
      const {width,scroll}=await dimensions();
      assert(scroll>width,'terminal must overflow for this gesture');
      // Start below the floating toolbar so the drag lands on xterm.
      const y=245;
      for(let i=0;i<=8;i++){
        const x=width*(toRight ? 0.76-i*0.08 : 0.12+i*0.08);
        await cdp.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[{x,y,id:1}]});
        await sleep(20);
      }
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await wait(async()=>{
        const d=await dimensions();
        return Math.abs(d.left-(toRight?d.scroll-d.width:0))<=1;
      },toRight?'pan to last column':'pan back to first column');
      const edge=await host.evaluate((el,right)=>{
        const grid=el.querySelector('.xterm-screen').getBoundingClientRect();
        const box=el.getBoundingClientRect();
        return right?grid.right-box.right:grid.left-box.left;
      },toRight);
      assert(Math.abs(edge)<=1,'edge column is visible');
      assert.equal(await mobile.locator('.session-tab.selected').getAttribute('data-instance-id'),id);
    }
    const initial=await dimensions();
    assert.equal(initial.width,landscape.width);
    assert.equal(initial.scale,'none');
    assert.equal(initial.cols,desktop.activeCols);
    assert(initial.screen<initial.width);
    report('landscape',initial);
    const toggle = mobile.locator('.terminal-slot:not([hidden]) .terminal-keyboard-control');
    await toggle.tap();
    await mobile.locator('.hub-virtual-keyboard').waitFor();
    await sleep(300);
    assert.equal((await dimensions()).screen,initial.screen);
    await toggle.tap();
    await mobile.locator('.hub-virtual-keyboard').waitFor({state:'hidden'});
    await wait(()=>host.evaluate(el=>Math.abs(el.getBoundingClientRect().top)<1),'keyboard shift cleared');
    await mobile.setViewportSize({width:390,height:844});
    await wait(async()=> (await dimensions()).width===390,'portrait');
    assert.equal((await dimensions()).screen,initial.screen);
    await pan(true);await pan(false);
    await mobile.setViewportSize({width:480,height:320});
    await wait(async()=> (await dimensions()).width===480,'narrow landscape');
    assert.equal((await dimensions()).screen,initial.screen);
    await pan(true);await pan(false);
    await mobile.setViewportSize(landscape);
    await wait(async()=> (await dimensions()).width===landscape.width,'landscape restored');
    const after = await state();
    assert.deepEqual([after.leaderDevice,after.activeCols,after.activeRows],['desktop',desktop.activeCols,desktop.activeRows]);

    // A wider desktop still has six panes, now with columns beyond the phone.
    await page.setViewportSize({width:3300,height:1400});
    await wait(async()=> (await dimensions()).screen>landscape.width,'wide desktop grid');
    const wide=await dimensions();
    assert.equal(wide.scale,'none');
    assert(Math.abs(wide.screen/wide.cols-initial.screen/initial.cols)<0.05);
    await page.locator(`.terminal-slot[data-instance-id="${id}"] .xterm-helper-textarea`).focus();
    await page.keyboard.type(`printf '%${wide.cols}s\\n' RIGHT`);
    await page.keyboard.press('Enter');
    await wait(()=>host.evaluate(el=>{
      const index=[...document.querySelectorAll('.real-terminal')].indexOf(el.closest('.real-terminal'));
      const term=window.reviewTerm(index);
      const b=term.buffer.active;
      return b.getLine(b.baseY+b.cursorY-1)?.translateToString(false).endsWith('RIGHT');
    }),'real shell output in final column');
    await pan(true);
    report('wideGrid',await dimensions());
    await pan(false);
  } finally {await phone.close();}
};
