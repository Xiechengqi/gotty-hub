// Manual Chromium regression with a desktop grid and a second, touch-only client.
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const path = require('node:path');
const {PNG} = require('../frontend/node_modules/pngjs');

module.exports = async ({page,context,browser,launchOptions,hub,ids,devices,api,wait,sleep,dir,report,installInspection,errors}) => {
  const members = ids.slice(0,6), id = members[1];
  const group = 'split-'+randomBytes(16).toString('hex');
  const monitor = {width:1920,height:1080};
  await page.setViewportSize(monitor);
  const original = await api('/me/workspace');
  await api('/me/workspace',{revision:original.revision,writeId:randomBytes(16).toString('hex'),
    units:[{id:group,members},...original.units.filter(unit=>!members.includes(unit.id))]},'PUT');
  await page.locator(`.session-tab[data-tab-id="${group}"] .tab-trigger`).click();
  await wait(async()=>await page.locator('.terminal-slot:not([hidden]) .xterm-screen').count()===6,'six desktop panes');
  const state = async () => (await fetch(devices[1].url+'/-/terminal-state')).json();
  await wait(async()=> (await state()).leaderDevice==='desktop','desktop elected');
  const desktop = await state();
  const request = target => target.evaluate(id=>window.reviewSockets.find(socket=>socket.url.includes(id)&&socket.readyState===1)?.reviewResize,id);
  const desktopRequest = await request(page);
  assert.equal(desktop.activeCols,desktopRequest.localColumns);
  assert.equal(desktop.activeRows,desktopRequest.rows);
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
        margins:[grid.left-box.left,box.right-grid.right], spacing:term.options.letterSpacing, lineHeight:term.options.lineHeight,
        font:[term.options.fontSize,glyph.width,glyph.height,grid.height/term.rows],
      };
    });
    const confirmed = async cols => {
      await wait(async()=>{
        const current=await state();
        return current.activeCols===cols && current.activeRows===desktop.activeRows &&
          current.leaderClientId===desktop.leaderClientId && (await dimensions()).cols===cols;
      },'widest shared PTY with desktop rows and controller');
    };
    const filled = async cols => {
      await confirmed(cols);
      const d=await dimensions();
      assert.equal(d.width,landscape.width);
      assert.equal(d.spacing,0);
      assert.equal(d.lineHeight,1);
      assert.equal(d.scale,'none');
      assert.equal(d.scroll,d.width);
      assert.equal(d.margins[0],0);
      assert(d.margins[1]>=0 && d.margins[1]<14+d.screen/cols+1,'only the xterm scrollbar and a partial cell remain');
      return d;
    };
    const cdp = await phone.newCDPSession(mobile);
    const pane = page.locator(`.terminal-slot[data-instance-id="${id}"]`);
    const desktopHost=pane.locator('.xterm-host');
    async function dragDesktop(toRight, scrollbar) {
      const box=await desktopHost.boundingBox();
      const {overflow,bar}=await desktopHost.evaluate(el=>({overflow:el.scrollWidth-el.clientWidth,bar:el.offsetHeight-el.clientHeight}));
      assert(overflow>0);
      if(scrollbar) assert(bar>0,'desktop horizontal scrollbar is visible');
      const y=box.y+box.height*(scrollbar?1:0.65)-(scrollbar?bar/2:0);
      const x=box.x+box.width/2;
      const direction=(toRight?1:-1)*(scrollbar?1:-1);
      await page.mouse.move(x,y);
      if(!scrollbar) await page.keyboard.down('Shift');
      await page.mouse.down();
      await page.mouse.move(x+direction*(overflow+20),y,{steps:12});
      await page.mouse.up();
      if(!scrollbar) await page.keyboard.up('Shift');
      await wait(()=>desktopHost.evaluate((el,right)=>{
        const box=el.getBoundingClientRect(), grid=el.querySelector('.xterm-screen').getBoundingClientRect();
        return !el.hasAttribute('data-panning') && Math.abs(right?grid.right-box.left-el.clientWidth:grid.left-box.left)<=1;
      },toRight),'mouse drag to '+(toRight?'last':'first')+' column');
      assert(!await desktopHost.evaluate(el=>window.reviewTerm([...document.querySelectorAll('.real-terminal')].indexOf(el.closest('.real-terminal'))).hasSelection()));
    }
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
    async function checkLastColumn(name,viewport=host) {
      const x=await viewport.evaluate(el=>{
        const term=window.reviewTerm([...document.querySelectorAll('.real-terminal')].indexOf(el.closest('.real-terminal')));
        const grid=el.querySelector('.xterm-screen').getBoundingClientRect();
        return Math.floor((grid.right-el.getBoundingClientRect().left-grid.width/term.cols/2)*devicePixelRatio);
      });
      // Wait for the transient xterm scrollbar to fade over the final cell.
      await wait(async()=>{
        const png=PNG.sync.read(await viewport.screenshot({path:path.join(dir,name+'.png')}));
        if(x<0 || x>=png.width) return false;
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
      const target=toRight?scroll-width:0;
      // A zoomed desktop can be wider than two phone screens. Repeat
      // real gestures without depending on Chromium's inertial distance.
      for(let gesture=0;gesture<Math.ceil((scroll-width)/(width*0.6));gesture++){
        for(let i=0;i<=8;i++){
          const x=width*(toRight ? 0.9-i*0.1 : 0.1+i*0.1);
          await cdp.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[{x,y,id:1}]});
          await sleep(20);
        }
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await sleep(180);
        if(Math.abs((await dimensions()).left-target)<=1) break;
      }
      assert(Math.abs((await dimensions()).left-target)<=1,JSON.stringify({target,after:await dimensions()}));
      const edge=await host.evaluate((el,right)=>{
        const grid=el.querySelector('.xterm-screen').getBoundingClientRect();
        const box=el.getBoundingClientRect();
        return right?grid.right-box.right:grid.left-box.left;
      },toRight);
      assert(Math.abs(edge)<=1,'edge column is visible');
      assert.equal(await mobile.locator('.session-tab.selected').getAttribute('data-instance-id'),id);
    }
    await wait(async()=> (await request(mobile))?.localColumns>desktop.activeCols,'phone reports wider viewport');
    const capacity=(await request(mobile)).localColumns;
    const initial=await filled(capacity);
    const widened=await request(page);
    assert.deepEqual([widened.columns,widened.localColumns,widened.rows],[capacity,desktop.activeCols,desktop.activeRows]);
    assert.match(await pane.locator('.terminal-connections').getAttribute('title'),/Shift/);
    report('landscape',{desktop:desktop.activeCols,rows:desktop.activeRows,...initial});
    await printLine('WIDEST');
    await checkLastColumn('mobile-split-widest');
    await dragDesktop(true,false);
    await checkLastColumn('desktop-split-last-column',desktopHost);
    await dragDesktop(false,false);
    await dragDesktop(true,true);await dragDesktop(false,true);
    report('desktopDrag',{shiftDrag:true,scrollbar:true});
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
    await confirmed(desktop.activeCols);
    const portrait=await dimensions();
    assert.deepEqual(portrait.font,initial.font);
    assert(portrait.screen<initial.screen);
    await pan(true);await pan(false);
    await mobile.setViewportSize({width:480,height:320});
    await wait(async()=> (await dimensions()).width===480,'narrow landscape');
    assert.equal((await dimensions()).screen,portrait.screen);
    await pan(true);await pan(false);
    await mobile.setViewportSize(landscape);
    assert.deepEqual(await filled(capacity),initial);
    // The phone's socket stays connected to this terminal on a tab switch.
    await mobile.locator(`.session-tab[data-instance-id="${members[2]}"] .tab-trigger`).click();
    await wait(async()=>(await state()).activeCols===desktop.activeCols,'hidden phone releases width');
    await mobile.locator(`.session-tab[data-instance-id="${id}"] .tab-trigger`).click();
    assert.deepEqual(await filled(capacity),initial);

    // The retained desktop controller should remember the phone's width.
    // Even a transient shrink on return would make a TUI redraw twice.
    await host.evaluate(el=>{
      const term=window.reviewTerm([...document.querySelectorAll('.real-terminal')].indexOf(el.closest('.real-terminal')));
      window.sharedResizes=[];
      window.resizeWatch=term.onResize(size=>window.sharedResizes.push(size));
    });
    await page.locator(`.session-tab[data-instance-id="${ids[6]}"] .tab-trigger`).click();
    await wait(async()=>(await state()).leaderRetained,'desktop hidden with retained grid');
    await sleep(750);
    await page.locator(`.session-tab[data-tab-id="${group}"] .tab-trigger`).click();
    await wait(async()=>(await state()).leaderVisible,'desktop controller returns');
    await sleep(900);
    assert.deepEqual(await mobile.evaluate(()=>{window.resizeWatch.dispose();return window.sharedResizes;}),[]);
    report('desktopTabReturn',{intermediateResizes:0});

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
    const restored=await filled(capacity);
    assert.deepEqual(restored,initial);
    assert.equal((await request(mobile)).localColumns,capacity);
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
    await page.setViewportSize(monitor);
    await filled(capacity);
    // A smaller six-pane grid falls below GoTTY's default minimum of 60.
    await page.setViewportSize({width:1280,height:800});
    await wait(async()=> (await request(page)).localColumns<60 && (await state()).activeRows<desktop.activeRows,'small six-pane monitor');
    assert.equal((await state()).activeCols,capacity);
    assert.deepEqual((await dimensions()).font,initial.font);
    await page.setViewportSize(monitor);
    await filled(capacity);
    await mobile.close();
    await wait(async()=> (await state()).activeCols===desktop.activeCols,'disconnected phone releases width');
    report('release',{portrait:true,hidden:true,disconnected:true});
  } finally {await scaled.close();}
};
