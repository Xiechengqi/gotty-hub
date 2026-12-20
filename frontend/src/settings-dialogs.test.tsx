import {act} from 'react';
import {afterEach,beforeAll,expect,it,vi} from 'vitest';

// main.tsx mounts the whole app into #root on import; drive it through the
// real settings menu and dialogs with the network layer mocked.
let upgradeSettings:unknown={source:'direct'};
const idle={id:'',active:false,cancellable:false,stage:'',target:'',downloaded:0,total:0};
let upgrade=idle;
let upgradeCount=0;
let pendingStatus:Promise<typeof idle>|undefined;
const calls:{path:string;body:unknown;method?:string}[]=[];
// No instance is online here, so keep xterm.js (and its canvas probe) out of jsdom.
vi.mock('./terminal/Terminal',()=>({RealTerminal:()=>null}));
vi.mock('./terminal/TerminalPreview',()=>({TerminalPreview:()=>null}));
const admin=vi.hoisted(()=>({value:true}));
vi.mock('./api',async importOriginal=>({...await importOriginal<typeof import('./api')>(),api:vi.fn(async(path:string,body?:unknown,method?:string)=>{
  calls.push({path,body,method});
  if(path==='/me')return {id:'u1',username:'alice',csrf:'c',hub_address:'http://hub.test',is_admin:admin.value};
  if(path==='/instances')return [];
  if(path==='/me/preferences')return {};
  if(path==='/me/sessions'&&!method)return {sessions:[{expires:1},{expires:2}]};
  if(path==='/me/password')return {id:'u1',username:'alice',csrf:'c2',hub_address:'http://hub.test',is_admin:admin.value};
  if(path==='/admin/upgrade-settings'){if(method==='PUT')upgradeSettings=body;return upgradeSettings;}
  if(path==='/admin/upgrade'){
    if(!body)return pendingStatus??upgrade;
    upgrade={...idle,id:String(++upgradeCount),active:true,cancellable:true,stage:'checking'};
    return {ok:true,update:upgrade};
  }
  if(path==='/admin/upgrade/cancel'){
    if(!upgrade.cancellable||(body as {id:string}).id!==upgrade.id)throw new Error('upgrade_not_cancellable');
    upgrade={...upgrade,active:false,cancellable:false,stage:'cancelled'};
    return {...upgrade,active:true,stage:'cancelling'};
  }
  if(path.startsWith('/admin/'))return path==='/admin/dashboard'?{users:1,instances:0,online:0,sessions:1,offline:0,uptime_seconds:5,version:'0.2.0',revision:'r'}:{active:false,stage:'',target:'',downloaded:0,total:0};
  return {};
})}));
beforeAll(async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('CSS',{escape:(value:string)=>value.replace(/[^\w-]/g,'\\$&')});
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){}}));
  vi.stubGlobal('EventSource',class{addEventListener(){}close(){}onerror=null});
  vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
  localStorage.setItem('gotty-hub.locale','zh-CN');
  document.body.innerHTML='<div id="root"></div>';
  await act(async()=>{await import('./main');});
});
afterEach(()=>{calls.length=0;upgrade=idle;pendingStatus=undefined;});
const button=(name:string)=>[...document.querySelectorAll('button')].find(item=>item.textContent?.trim()===name||item.getAttribute('aria-label')===name);
const consoleButton=(name:string)=>[...document.querySelectorAll<HTMLButtonElement>('.admin-modal button')].find(item=>item.textContent?.trim()===name);
const click=async(name:string)=>{await act(async()=>consoleButton(name)!.click())};
const dialog=(name:string)=>[...document.querySelectorAll('[role=dialog]')].find(item=>item.textContent?.includes(name));
async function choose(item:string){
  await act(async()=>button('设置')!.click());
  const entry=[...document.querySelectorAll('[role=dialog] button')].find(node=>node.textContent===item);
  expect(entry,`${item} must be in the settings menu`).toBeDefined();
  await act(async()=>(entry as HTMLButtonElement).click());
}
async function type(label:string,value:string){
  const field=[...document.querySelectorAll('input')].find(input=>document.querySelector(`label[for="${input.id}"]`)?.textContent?.includes(label)||input.getAttribute('aria-label')===label)!;
  await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}));});
}
async function close(){await act(async()=>document.querySelector<HTMLButtonElement>('.admin-modal button[aria-label="关闭"]')!.click());}

it('replaces the old account dialog with a settings menu',async()=>{
  expect(button('设置'),'settings trigger').toBeDefined();
  expect(button('账号与安全'),'legacy account button removed').toBeUndefined();
});
it('opens the console for administrators',async()=>{
  await choose('控制台');
  expect(dialog('统计')??dialog('控制台'),'console dialog').toBeDefined();
  expect(calls.some(call=>call.path==='/admin/dashboard')).toBe(true);
  await close();
});
it('uses the selected GitHub upgrade route and keeps restart independent',async()=>{
  await choose('控制台');
  await click('升级与重启');
  await act(async()=>document.querySelector<HTMLElement>('details summary')!.click());
  const source=document.querySelector<HTMLSelectElement>('#upgrade-source')!;
  const select=async(value:string)=>{await act(async()=>{source.value=value;source.dispatchEvent(new Event('change',{bubbles:true}));})};
  expect(source.selectedOptions[0].textContent).toBe('不使用（直连）');
  await click('检查更新');
  expect(calls.some(call=>call.path==='/admin/version?source=direct')).toBe(true);
  await select('sina');
  expect(upgradeSettings).toEqual({source:'sina'});
  await click('检查更新');
  expect(calls.some(call=>call.path==='/admin/version?source=sina')).toBe(true);
  await click('升级系统');await click('确认');await click('取消');
  await select('direct');
  await click('升级系统');await click('确认');await click('取消');
  expect(upgradeSettings).toEqual({source:'direct'});
  await select('custom');
  await type('HTTPS 代理前缀','https://user:password@example.com');
  const blur=async()=>{await act(async()=>{document.getElementById('upgrade-prefix')!.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));});};
  await blur();
  expect(button('升级系统')!.disabled).toBe(true);
  expect(upgradeSettings).toEqual({source:'direct'});
  await click('重启系统');await click('确认');
  expect(calls.some(call=>call.path==='/admin/restart'&&JSON.stringify(call.body)==='{}')).toBe(true);
  await type('HTTPS 代理前缀','https://mirror.example/gh/');
  await blur();
  expect(upgradeSettings).toEqual({source:'custom',github_proxy_base_url:'https://mirror.example/gh'});
  await click('统计概览');await click('升级与重启');
  expect(document.querySelector<HTMLInputElement>('#upgrade-prefix')!.value).toBe('https://mirror.example/gh');
  await click('升级系统');await click('确认');
  expect(calls.filter(call=>call.path==='/admin/upgrade'&&call.body).map(call=>call.body)).toEqual([
    {source:'sina'},{source:'direct'},{source:'custom',github_proxy_base_url:'https://mirror.example/gh'},
  ]);
  await click('取消');
  await close();
});
it('cancels the displayed upgrade immediately and ignores polls from before it started',async()=>{
  await choose('控制台');
  await click('统计概览');
  let respond!:(value:typeof idle)=>void;
  pendingStatus=new Promise(resolve=>{respond=resolve});
  await click('升级与重启');
  await click('升级系统');await click('取消');
  expect(calls.some(call=>call.path==='/admin/upgrade/cancel')).toBe(false);
  await click('升级系统');await click('确认');
  expect(dialog('检查版本')).toBeDefined();
  const id=upgrade.id;
  pendingStatus=undefined;
  await act(async()=>respond(idle));
  expect(button('升级系统')!.disabled).toBe(true);
  expect(button('重启系统')!.disabled).toBe(true);
  pendingStatus=new Promise(resolve=>{respond=resolve});
  await click('取消');
  expect(calls).toContainEqual({path:'/admin/upgrade/cancel',body:{id},method:undefined});
  expect(dialog('正在取消升级')).toBeDefined();
  expect(consoleButton('取消')).toBeUndefined();
  expect(button('升级系统')!.disabled).toBe(true);
  expect(button('重启系统')!.disabled).toBe(true);
  pendingStatus=undefined;
  await act(async()=>respond(upgrade));
  expect(dialog('升级已取消')).toBeDefined();
  expect(button('升级系统')!.disabled).toBe(false);
  expect(button('重启系统')!.disabled).toBe(false);
  expect(calls.some(call=>call.path==='/admin/restart')).toBe(false);
  await close();
});
it('recognizes an existing download and refreshes if replacement wins the cancellation race',async()=>{
  upgrade={...idle,id:'existing',stage:'downloading',active:true,cancellable:true,total:100,downloaded:40};
  await choose('控制台');await click('升级与重启');
  expect(dialog('下载中')).toBeDefined();
  expect(consoleButton('取消')!.disabled).toBe(false);
  upgrade={...upgrade,stage:'restarting',cancellable:false};
  await click('取消');
  expect(dialog('重启中')).toBeDefined();
  expect(dialog('无法取消本次升级')).toBeDefined();
  expect(consoleButton('取消')).toBeUndefined();
  expect(button('升级系统')!.disabled).toBe(true);
  await close();
});
it('validates and saves a new password in its own dialog',async()=>{
  await choose('修改密码');
  expect(dialog('为当前账号设置新的登录密码'),'password dialog').toBeDefined();
  await type('新密码','long enough password');await type('确认密码','different password!!');
  await act(async()=>button('保存密码')!.click());
  expect(document.querySelector('[role=alert]')?.textContent).toBeTruthy();
  expect(calls.some(call=>call.path==='/me/password')).toBe(false);
  await type('确认密码','long enough password');
  await act(async()=>button('保存密码')!.click());
  expect(calls).toContainEqual({path:'/me/password',body:{password:'long enough password'},method:'PUT'});
  expect(dialog('为当前账号设置新的登录密码'),'password dialog closes after saving').toBeUndefined();
});
it('signs out of the current account from the logout dialog',async()=>{
  await choose('退出');
  expect(dialog('有效登录会话: 2'),'logout dialog shows active sessions').toBeDefined();
  expect(button('退出所有设备')).toBeDefined();
  await act(async()=>button('退出当前账号')!.click());
  expect(calls).toContainEqual({path:'/auth/logout',body:{},method:undefined});
  expect(button('设置'),'signed-out settings entry opens login').toBeDefined();
  expect(button('登录')).toBeDefined();
});
