// Manual Chromium regression with a desktop grid and a second, touch-only client.
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');

module.exports = async ({page,context,browser,hub,ids,devices,api,wait,sleep,report,errors}) => {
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
    const mobile = await phone.newPage();
    mobile.on('pageerror',error=>errors.push(error.stack));
    await mobile.goto(hub,{waitUntil:'domcontentloaded'});
    await mobile.locator(`.session-tab[data-instance-id="${id}"] .tab-trigger`).click();
    const host = mobile.locator(`.terminal-slot[data-instance-id="${id}"] .xterm-host[data-terminal-presented=true]`);
    await host.waitFor();
    const dimensions = () => host.evaluate(el=>({
      width:el.clientWidth, scroll:el.scrollWidth,
      screen:el.querySelector('.xterm-screen').getBoundingClientRect().width,
      cols:JSON.parse(el.dataset.terminalGeometry).columns,
    }));
    const filled = async () => {
      const d = await dimensions();
      return Math.abs(d.screen-d.width)<1 && d.scroll===d.width && d.cols===desktop.activeCols;
    };
    await wait(filled,'narrow shared grid fills phone width');
    report('landscape',await dimensions());
    const toggle = mobile.locator('.terminal-slot:not([hidden]) .terminal-keyboard-control');
    await toggle.tap();
    await mobile.locator('.hub-virtual-keyboard').waitFor();
    await sleep(300);
    assert(await filled());
    await toggle.tap();
    await mobile.locator('.hub-virtual-keyboard').waitFor({state:'hidden'});
    await mobile.setViewportSize({width:390,height:844});
    await wait(async()=> (await dimensions()).screen<landscape.width-1,'portrait resets scale');
    const portrait = await dimensions();
    assert(portrait.screen > portrait.width);
    await mobile.setViewportSize({width:480,height:320});
    await sleep(300);
    const narrow = await dimensions();
    assert.equal(narrow.screen,portrait.screen);
    assert(narrow.scroll > narrow.width);
    report('narrowLandscape',narrow);
    await mobile.setViewportSize(landscape);
    await wait(filled,'landscape fills again');
    const after = await state();
    assert.deepEqual([after.leaderDevice,after.activeCols,after.activeRows],['desktop',desktop.activeCols,desktop.activeRows]);
  } finally {await phone.close();}
};
