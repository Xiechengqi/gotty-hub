// Manual Chromium regression with a desktop grid and a second, touch-only client.
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const path = require('node:path');
const {PNG} = require('../frontend/node_modules/pngjs');

module.exports = async ({page,context,browser,launchOptions,hub,ids,devices,api,wait,sleep,dir,report,installInspection,errors}) => {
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
  // Chromium's native DPR must also match deviceScaleFactor for xterm's
  // WebGL canvas to contain every column at the configured font size.
  const dpr = 3;
  const scaled = await browser.browserType().launch({...launchOptions,args:[...launchOptions.args,`--force-device-scale-factor=${dpr}`]});
  try {
    const phone = await scaled.newContext({viewport:landscape,isMobile:true,hasTouch:true,deviceScaleFactor:dpr});
    await phone.addCookies(await context.cookies());
    await phone.addInitScript(installInspection);
    const mobile = await phone.newPage();
    mobile.on('pageerror',error=>errors.push(error.stack));
    await mobile.goto(hub,{waitUntil:'domcontentloaded'});
    await mobile.locator(`.session-tab[data-instance-id="${id}"] .tab-trigger`).click();
    const host = mobile.locator(`.terminal-slot[data-instance-id="${id}"] .xterm-host[data-terminal-presented=true]`);
    await host.waitFor();
    const dimensions = () => host.evaluate(el=>{
      const term=window.reviewTerm([...document.querySelectorAll('.real-terminal')].indexOf(el.closest('.real-terminal')));
      const grid=el.querySelector('.xterm-screen').getBoundingClientRect();
      const box=el.getBoundingClientRect();
      const glyph=term._core._renderService.dimensions.device.char;
      return {
        width:el.clientWidth, scroll:el.scrollWidth, left:el.scrollLeft,
        scale:getComputedStyle(term.element).transform, screen:grid.width, cols:term.cols,
        margins:[grid.left-box.left,box.right-grid.right], spacing:term.options.letterSpacing,
        font:[term.options.fontSize,glyph.width,glyph.height,grid.height/term.rows],
      };
    });
    const filled = async cols => {
      await wait(async()=>{
        const d=await dimensions();
        return d.width===landscape.width && d.cols===cols && d.spacing>0 && d.width-d.screen<cols/dpr+1;
      },'narrow desktop grid fills the phone');
      const d=await dimensions();
      assert.equal(d.scale,'none');
      assert.equal(d.scroll,d.width);
      assert(d.margins.every(m=>m>=0&&m<=cols/dpr/2+1),'only integer spacing remainder at each edge');
      return d;
    };
    const cdp = await phone.newCDPSession(mobile);
    const pane = page.locator(`.terminal-slot[data-instance-id="${id}"]`);
    async function printLine(label) {
      await pane.locator('.xterm-helper-textarea').focus();
      // Put a full-width ANSI row below the floating controls. Use the real
      // shell's column count, so a local resize cannot fake a passing test.
      await page.keyboard.type(`printf '\\n%.0s' {1..24}; printf '\\033[48;2;50;110;130m%*s\\033[0m\\n' "$COLUMNS" ${label}`);
      await page.keyboard.press('Enter');
      await wait(()=>host.evaluate((el,label)=>{
        const index=[...document.querySelectorAll('.real-terminal')].indexOf(el.closest('.real-terminal'));
        const b=window.reviewTerm(index).buffer.active;
        return b.getLine(b.baseY+b.cursorY-1)?.translateToString(false).endsWith(label);
      },label),'real shell output in final column');
    }
    async function checkLastColumn(name) {
      const d=await dimensions();
      const x=Math.floor((d.width-d.margins[1]-d.screen/d.cols/2)*dpr);
      // Wait for the transient xterm scrollbar to fade over the final cell.
      await wait(async()=>{
        const png=PNG.sync.read(await mobile.screenshot({path:path.join(dir,name+'.png')}));
        for(let y=Math.floor(png.height/2);y<png.height;y++) {
          const i=4*(y*png.width+x);
          if(png.data[i]===50 && png.data[i+1]===110 && png.data[i+2]===130) return true;
        }
      },'last column of the ANSI row is visible');
    }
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
    const initial=await filled(desktop.activeCols);
    const reportedCols=()=>mobile.evaluate(id=>window.reviewSockets.find(s=>s.url.includes(id)&&s.readyState===1)?.reviewResize?.columns,id);
    await wait(async()=>await reportedCols()>initial.cols,'phone reports unspaced viewport');
    const capacity=await reportedCols();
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
    await wait(async()=> {const d=await dimensions(); return d.width===390 && d.spacing===0;},'portrait');
    const portrait=await dimensions();
    assert.deepEqual(portrait.font,initial.font);
    assert(portrait.screen<initial.screen);
    await pan(true);await pan(false);
    await mobile.setViewportSize({width:480,height:320});
    await wait(async()=> (await dimensions()).width===480,'narrow landscape');
    assert.equal((await dimensions()).screen,portrait.screen);
    await pan(true);await pan(false);
    await mobile.setViewportSize(landscape);
    assert.deepEqual(await filled(desktop.activeCols),initial);
    await wait(async()=>await reportedCols()===capacity,'native phone capacity restored');
    const after = await state();
    assert.deepEqual([after.leaderDevice,after.activeCols,after.activeRows],['desktop',desktop.activeCols,desktop.activeRows]);

    // Enlarge this exact desktop pane while the phone stays in landscape.
    await pane.locator('.pane-identity').click();
    await wait(async()=> (await dimensions()).screen>landscape.width,'enlarged desktop grid');
    const wide=await dimensions();
    assert.equal(wide.scale,'none');
    assert.equal(wide.spacing,0);
    assert.deepEqual(wide.font,initial.font);
    assert(Math.abs(wide.screen/wide.cols-portrait.screen/portrait.cols)<0.05);
    await printLine('RIGHT');
    await pan(true);
    report('wideGrid',await dimensions());
    await checkLastColumn('mobile-enlarged-last-column');
    await page.locator('.pane-zoom-close').click();
    const restored=await filled(desktop.activeCols);
    assert.deepEqual(restored,initial);
    assert.equal(await reportedCols(),capacity);
    report('restoredSplit',restored);
    await printLine('RESTORED');
    await checkLastColumn('mobile-split-restored');

    // A large monitor can also fit a wide terminal without enlarging a pane.
    await page.setViewportSize({width:3300,height:1400});
    await wait(async()=> (await dimensions()).screen>landscape.width,'wide six-pane desktop');
    const large=await dimensions();
    assert.equal(large.spacing,0);
    assert.deepEqual(large.font,initial.font);
    await pan(true);await pan(false);
  } finally {await scaled.close();}
};
