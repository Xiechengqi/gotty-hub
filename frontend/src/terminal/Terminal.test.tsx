import {act} from 'react';
import {File as NodeFile} from 'node:buffer';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {RealTerminal, type TerminalActions} from './Terminal';
import {PasteProgress} from './PasteProgress';
const state=vi.hoisted(()=>({terminals:[] as any[],geometry:{cols:80,rows:24}}));
vi.mock('@gotty/terminal-core/fonts',async original=>{
 const actual=await original<typeof import('@gotty/terminal-core/fonts')>();
 return {...actual,ensureFont:vi.fn(async(id:string)=>({fontFamily:actual.fontById(id)!.value,cached:true}))};
});
vi.mock('@xterm/xterm',()=>({Terminal:class {
 options:any;cols=80;rows=24;unicode={activeVersion:'6'};modes={bracketedPasteMode:true};textarea=document.createElement('textarea');
 buffer={active:{type:'normal',cursorX:0,cursorY:0,baseY:0,viewportY:0},onBufferChange:()=>({dispose(){}})};
 parser={registerOscHandler:()=>({dispose(){}}),registerCsiHandler:()=>({dispose(){}}),registerEscHandler:()=>({dispose(){}})};clear=vi.fn();focus=vi.fn(()=>this.textarea.focus());dispose=vi.fn();write=vi.fn((_data:any,callback?:()=>void)=>callback?.());reset=vi.fn();scrollToBottom=vi.fn();resize=vi.fn((cols:number,rows:number)=>{this.cols=cols;this.rows=rows;});
 constructor(options:any){this.options=options;state.terminals.push(this);}
 loadAddon(){}open(element:HTMLElement){element.append(this.textarea);}attachCustomKeyEventHandler(){}
 clearSelection(){}scrollToLine(){}onScroll(){return {dispose(){}};}onCursorMove(){return {dispose(){}};}onWriteParsed(){return {dispose(){}};}onRender(){return {dispose(){}};}onKey(){return {dispose(){}};}
 onData(){return {dispose(){}};}onBinary(){return {dispose(){}};}onResize(){return {dispose(){}};}onSelectionChange(){return {dispose(){}};}hasSelection(){return false;}
}}));
vi.mock('@xterm/addon-fit',()=>({FitAddon:class {proposeDimensions(){return state.geometry;}}}));
vi.mock('@xterm/addon-web-links',()=>({WebLinksAddon:class {}}));
vi.mock('@xterm/addon-unicode11',()=>({Unicode11Addon:class {}}));
vi.mock('@xterm/addon-image',()=>({ImageAddon:class {}}));
vi.mock('@xterm/addon-webgl',()=>({WebglAddon:class {onContextLoss(){}}}));
vi.mock('./ShareManager',()=>({ShareManager:({trigger}:any)=>trigger}));
vi.mock('./Transfer',()=>({createTransfer:()=>({consume(){},dispose(){}}),TransferModal:()=>null}));
vi.mock('../api',async importOriginal=>({...await importOriginal<typeof import('../api')>(),api:vi.fn(async()=>({ticket:'ticket'}))}));
class Socket {
 static OPEN=1;static CONNECTING=0;static CLOSED=3;
 readyState=0;bufferedAmount=0;onopen:any;onmessage:any;onclose:any;send=vi.fn();
 constructor(){sockets.push(this);}close(){this.readyState=3;this.onclose?.(new CloseEvent('close'));}
}
let sockets:Socket[]=[];
let actions:Record<string,TerminalActions>={};
const registerActions=(id:string,value:TerminalActions|undefined)=>{if(value)actions[id]=value;else delete actions[id];};
let node:HTMLDivElement;let root:ReturnType<typeof createRoot>;
beforeEach(()=>{
 sockets=[];actions={};state.terminals=[];state.geometry={cols:80,rows:24};localStorage.clear();
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.stubGlobal('WebSocket',Socket);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('CSS',{escape:(value:string)=>value});
 node=document.createElement('div');document.body.append(node);root=createRoot(node);
});
afterEach(async()=>{await act(async()=>root.unmount());node.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('applies wire preferences and renders GoTTY controls with real WebTTY dispatch',async()=>{
 await act(async()=>root.render(<RealTerminal id="one" writable files owner controls visible locale="zh-CN" onActions={registerActions}/>));
 await act(async()=>{sockets[0].readyState=1;sockets[0].onopen();});
 await act(async()=>{
  sockets[0].onmessage({data:'4'+JSON.stringify({'font-size':20,'scrollback-lines':900,'hub-config':{restart_mode:'exec',mobile_keys:false,themes:{nord:{background:'#2e3440',foreground:'#d8dee9'}}}})});
  sockets[0].onmessage({data:'73'});
 });
 expect(state.terminals[0].options).toMatchObject({fontSize:20,scrollback:900,fontFamily:"'DejaVu Sans Mono', monospace"});
 expect(node.querySelector<HTMLElement>('.real-terminal')?.style.getPropertyValue('--color-terminal-background')).toBe('#2e3440');
 for(const label of ['清理历史','上传文件']) expect(node.querySelector(`button[aria-label="${label} · one"]`)).not.toBeNull();
 expect(actions.one).toMatchObject({restartAvailable:true,canRestart:true});
 expect(node.querySelector('[aria-label="连接数: 3 · one"]')).not.toBeNull();
 await act(async()=>{node.querySelector<HTMLButtonElement>('[aria-label="清理历史 · one"]')!.click();});
 expect(sockets[0].send.mock.calls.some(([data])=>data.startsWith('1')&&atob(data.slice(1))==='clear\n')).toBe(true);
});
it('mounts one file browser action for the advertised socket and clears it on disconnect',async()=>{
 await act(async()=>root.render(<RealTerminal id="files" writable files visible locale="zh-CN"/>));
 const socket = sockets[0];
 await act(async()=>{socket.readyState=1;socket.onopen();});
 const selector = '.terminal-toolbar .terminal-browse-control';
 expect(node.querySelector(selector)).toBeNull();
 await act(async()=>{
  for(let n=0;n<2;n++)socket.onmessage({data:'4'+JSON.stringify({'file-browser':'socket'})});
 });
 expect(node.querySelectorAll(selector)).toHaveLength(1);
 expect(node.querySelector(selector)?.getAttribute('aria-label')).toBe('浏览文件 · files');
 expect(node.querySelector('.file-browser-btn')).toBeNull();
 await act(async()=>{socket.readyState=3;socket.onclose(new CloseEvent('close',{code:1008,reason:'Access revoked'}));});
 expect(node.querySelector(selector)).toBeNull();
});
it('keeps observer controls local and hides remote write and owner actions',async()=>{
 await act(async()=>root.render(<RealTerminal id="read" writable={false} files visible locale="en-US" onActions={registerActions}/>));
 expect(node.querySelector('[aria-label="Display settings"]')).toBeNull();
 for(const label of ['Clear history','Upload file','Browse files','Restart GoTTY']) expect(node.querySelector(`[aria-label="${label} · read"]`)).toBeNull();
 expect(actions.read).toMatchObject({restartAvailable:false,canRestart:false,refresh:expect.any(Function)});
 await act(async()=>actions.read.restart());
});
it('starts the file chooser upload and dismisses it if write permission changes during transfer',async()=>{
 await act(async()=>root.render(<RealTerminal id="one" writable files visible locale="zh-CN"/>));
 await act(async()=>{sockets[0].readyState=1;sockets[0].onopen();});
 await act(async()=>{sockets[0].onmessage({data:'4'+JSON.stringify({'hub-config':{upload_ack:true}})});sockets[0].onmessage({data:'616384'});});
 const input=node.querySelector<HTMLInputElement>('input[type="file"]')!;
 Object.defineProperty(input,'files',{value:[new NodeFile(['upload bytes'],'picker.txt')]});
 await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
 await vi.waitFor(()=>expect(sockets[0].send.mock.calls.some(([data])=>data[0]==='7'&&JSON.parse(data.slice(1)).name==='picker.txt')).toBe(true));
 expect(document.querySelector('[role="dialog"]')?.textContent).toContain('正在上传');
 await act(async()=>root.render(<RealTerminal id="one" writable={false} files visible locale="zh-CN"/>));
 await vi.waitFor(()=>expect(document.querySelector('[role="dialog"]')).toBeNull());
 expect(node.querySelector('.terminal-upload-control')).toBeNull();
});
it('refreshes a disconnected terminal by replacing its connection and retaining both renderers',async()=>{
 await act(async()=>root.render(<><RealTerminal id="one" writable visible locale="zh-CN" onActions={registerActions}/><RealTerminal id="two" writable visible locale="zh-CN" onActions={registerActions}/></>));
 expect(sockets).toHaveLength(2);
 const first=sockets[0];const second=sockets[1];const original=state.terminals[0];const other=state.terminals[1];
 original.options.disableStdin=true; // An interrupted transfer had disabled input.
 await act(async()=>actions.one.refresh());
 expect(sockets).toHaveLength(3);expect(first.readyState).toBe(3);expect(second.readyState).toBe(0);
 expect(original.dispose).not.toHaveBeenCalled();expect(other.dispose).not.toHaveBeenCalled();expect(state.terminals).toHaveLength(2);
 expect(original.options.disableStdin).toBe(false);
 await act(async()=>root.render(null));
 expect(actions).toEqual({});
});

it('applies account appearance without replacing either terminal or socket',async()=>{
 const render=(fontSize:number,theme='light')=>root.render(<RealTerminal id="one" writable visible locale="zh-CN" settings={{schemaVersion:1,theme,fontSize,fontId:'monospace'}}/>);
 await act(async()=>render(18));
 const term=state.terminals[0],socket=sockets[0];
 expect(term.options).toMatchObject({fontSize:18,fontFamily:'monospace',theme:{background:'#fafafa'}});
 await act(async()=>render(24,'paper'));
 expect(state.terminals).toHaveLength(1);expect(sockets).toHaveLength(1);expect(sockets[0]).toBe(socket);
 expect(term.dispose).not.toHaveBeenCalled();expect(term.options.fontSize).toBe(24);
 expect(term.options.theme).toMatchObject({background:'#f5f5d5',foreground:'#333333',selectionBackground:'#d7ddbd'});
 expect(node.querySelector<HTMLElement>('.real-terminal')?.style.getPropertyValue('--color-terminal-background')).toBe('#f5f5d5');
 expect(node.querySelector('[aria-label="显示设置"]')).toBeNull();
});

it('showing a second pane never steals focus and explicit requests focus either existing terminal',async()=>{
 const frames=new Map<number,FrameRequestCallback>();let sequence=0;
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.set(++sequence,callback);return sequence;});
 vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id));
 const flush=async()=>{for(let i=0;i<4;i++)await act(async()=>{const pending=[...frames.values()];frames.clear();for(const callback of pending)callback(performance.now());});};
 const handled=vi.fn();
 const render=(secondVisible:boolean,left=0,right=0)=>root.render(<>
  <RealTerminal id="one" writable visible focusRequest={left} onFocusHandled={handled} locale="zh-CN"/>
  <RealTerminal id="two" writable visible={secondVisible} focusRequest={right} onFocusHandled={handled} locale="zh-CN"/>
 </>);
 await act(async()=>render(false,1));await flush();
 const first=state.terminals[0],second=state.terminals[1];
 expect(document.activeElement).toBe(first.textarea);
 await act(async()=>render(true));await flush();
 expect(document.activeElement).toBe(first.textarea);expect(second.focus).not.toHaveBeenCalled();
 await act(async()=>{
  sockets[1].readyState=1;sockets[1].onopen();
 });
 await act(async()=>{
  sockets[1].onmessage({data:'a'+JSON.stringify({epoch:'epoch',mode:'tail',fromOffset:0})});
  sockets[1].onmessage({data:'b'+JSON.stringify({endOffset:0})});
 });
 expect(document.activeElement).toBe(first.textarea);expect(second.focus).not.toHaveBeenCalled();
 await act(async()=>render(true,0,2));await flush();
 expect(document.activeElement).toBe(second.textarea);expect(handled).toHaveBeenCalledWith('two',2);
 expect(state.terminals).toHaveLength(2);expect(sockets).toHaveLength(2);
 const dialog=document.createElement('div');dialog.setAttribute('role','dialog');dialog.tabIndex=-1;document.body.append(dialog);dialog.focus();
 await act(async()=>render(true,3));await flush();
 expect(document.activeElement).toBe(dialog);expect(handled).toHaveBeenCalledWith('one',3);
 dialog.remove();
});

it('renders at the confirmed PTY size while requesting the narrow viewport without resize feedback',async()=>{
 const frames=new Map<number,FrameRequestCallback>();let sequence=0;
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.set(++sequence,callback);return sequence;});
 vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id));
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(500);
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(600);
 const flush=async()=>{for(let i=0;i<4;i++)await act(async()=>{const pending=[...frames.values()];frames.clear();for(const callback of pending)callback(performance.now());});};
 state.geometry={cols:36,rows:18};
 await act(async()=>root.render(<RealTerminal id="narrow" writable visible locale="zh-CN"/>));
 // The socket can open before the deferred two-frame fit completes.
 await act(async()=>{sockets[0].readyState=1;sockets[0].onopen();});
 expect(sockets[0].send.mock.calls.some(([frame])=>frame[0]==='3'&&JSON.parse(frame.slice(1)).columns===36)).toBe(true);
 await flush();
 const sent=sockets[0].send.mock.calls.length;
 await act(async()=>{sockets[0].onmessage({data:'8'+JSON.stringify({activeCols:60,activeRows:20,policy:'leader'})});});
 const term=state.terminals[0];
 expect([term.cols,term.rows]).toEqual([60,20]);
 expect(sockets[0].send.mock.calls).toHaveLength(sent);
 const resizes=term.resize.mock.calls.length;
 await act(async()=>{sockets[0].onmessage({data:'8'+JSON.stringify({activeCols:60,activeRows:20,policy:'adaptive',leaderRetained:true,leaderDevice:'desktop'})});});
 expect(term.resize.mock.calls).toHaveLength(resizes);
 expect(JSON.parse(node.querySelector<HTMLElement>('.xterm-host')!.dataset.terminalGeometry!)).toMatchObject({columns:60,rows:20,retained:true,source:'desktop'});
 await act(async()=>root.render(<RealTerminal id="narrow" writable visible locale="zh-CN" settings={{schemaVersion:1,theme:'paper',fontSize:24,fontId:'monospace'}}/>));
 await flush();
 expect([term.cols,term.rows]).toEqual([60,20]);
 expect(state.terminals).toHaveLength(1);expect(sockets).toHaveLength(1);
});

it('waits for visible measurements and retains the last measured size on internal pane switches',async()=>{
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(500);
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(600);
 const render=(visible:boolean)=>root.render(<RealTerminal id="lease" writable visible={visible} locale="zh-CN"/>);
 await act(async()=>render(false));
 await act(async()=>{sockets[0].readyState=1;sockets[0].onopen();});
 const requests=()=>sockets[0].send.mock.calls.filter(([frame])=>frame[0]==='3').map(([frame])=>JSON.parse(frame.slice(1)));
 expect(requests()).toHaveLength(0);
 state.geometry={cols:140,rows:48};
 await act(async()=>render(true));
 expect(requests().at(-1)).toMatchObject({columns:140,rows:48,visible:true,pageVisible:true,paneVisible:true});
 state.geometry={cols:2,rows:1};
 await act(async()=>render(false));
 expect(requests().at(-1)).toMatchObject({columns:140,rows:48,visible:false,pageVisible:true,paneVisible:false});
 expect(state.terminals).toHaveLength(1);expect(sockets).toHaveLength(1);
});

it('shares the widest visible capacity through the adaptive controller without feeding the PTY grid back',async()=>{
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(640);
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(530);
 state.geometry={cols:76,rows:32};
 const render=(visible:boolean)=>root.render(<RealTerminal id="split" writable visible={visible} locale="zh-CN"/>);
 await act(async()=>render(true));
 const socket=sockets[0];
 const receive=(prefix:string,payload:object)=>act(async()=>socket.onmessage({data:prefix+JSON.stringify(payload)}));
 const widths=()=>socket.send.mock.calls.filter(([data])=>data.startsWith('3')).map(([data])=>JSON.parse(data.slice(1)));
 const geometry=(policy:string,leaderClientId:string,activeCols=76)=>receive('8',{activeCols,activeRows:32,leaderClientId,policy});
 const peer=(columns:number)=>receive('',{peer_columns:columns});
 await act(async()=>{socket.readyState=1;socket.onopen();});
 await receive('4',{'client-id':'desktop'});
 const initial=widths().length;
 await peer(99);
 for(const policy of ['fixed','median','leader']) await geometry(policy,'desktop');
 await geometry('adaptive','phone');
 expect(widths()).toHaveLength(initial);
 await geometry('adaptive','desktop');
 expect(widths().at(-1)).toMatchObject({localColumns:76,columns:99,rows:32,takeControl:false});
 expect(state.terminals[0].cols).toBe(76);
 await geometry('adaptive','desktop',99);
 expect(state.terminals[0].cols).toBe(99);
 await peer(99);
 await peer(4097);
 expect(widths()).toHaveLength(initial+1);
 await peer(60);
 expect(widths().at(-1)).toMatchObject({localColumns:76,columns:76,rows:32});
 await peer(0);
 expect(widths()).toHaveLength(initial+2);
 await peer(120);
 await geometry('adaptive','phone',120);
 expect(widths().at(-1)).toMatchObject({localColumns:76,columns:76});
 await act(async()=>render(false));
 const hidden=widths().length;
 await geometry('adaptive','desktop',120);
 await peer(130);
 expect(widths()).toHaveLength(hidden);
 expect(widths().at(-1)).toMatchObject({visible:false,paneVisible:false});
});

it('captures paste into the shared sender, renders a page portal and clears it on permission loss',async()=>{
 const render=(writable:boolean)=>root.render(<><RealTerminal id="paste-one" instanceName="实例 One" writable={writable} visible locale="zh-CN"/><PasteProgress locale="zh-CN"/></>);
 await act(async()=>render(true));
 await act(async()=>{sockets[0].readyState=1;sockets[0].onopen();});
 await act(async()=>{sockets[0].onmessage({data:'4'+JSON.stringify({'paste-protocol':1})});sockets[0].onmessage({data:'616384'});});
 const textarea=state.terminals[0].textarea;
 const event=new Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(event,'clipboardData',{value:{getData:()=> '中文🙂'.repeat(30000)}});
 await act(async()=>{textarea.focus();textarea.dispatchEvent(event);});
 await act(async()=>{await new Promise(resolve=>setTimeout(resolve,40));});
 const chunks=sockets[0].send.mock.calls.filter(([data])=>data[0]==='5');
 expect(chunks).toHaveLength(8);
 expect(document.activeElement).toBe(textarea);
 const card=document.body.querySelector('.terminal-paste-card');
 expect(card?.textContent).toContain('实例 One');
 expect(card?.closest('.real-terminal')).toBeNull();
 expect(card?.querySelector('progress')?.value).toBe(0);
 expect(event.defaultPrevented).toBe(true);
 await act(async()=>render(false));
 expect(document.querySelector('.terminal-paste-card')).toBeNull();
 const before=sockets.at(-1)!.send.mock.calls.length;
 const denied=new Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(denied,'clipboardData',{value:{getData:()=> 'denied'}});
 await act(async()=>state.terminals.at(-1).textarea.dispatchEvent(denied));
 expect(sockets.at(-1)!.send.mock.calls).toHaveLength(before);
});

it('uploads a pasted screenshot without sending image bytes as terminal input',async()=>{
 await act(async()=>root.render(<RealTerminal id="image-paste" writable files visible locale="zh-CN"/>));
 await act(async()=>{sockets[0].readyState=1;sockets[0].onopen();});
 await act(async()=>{sockets[0].onmessage({data:'4'+JSON.stringify({'hub-config':{upload_ack:true}})});sockets[0].onmessage({data:'616384'});});
 const png=new NodeFile([Uint8Array.from([137,80,78,71])],'image.png',{type:'image/png'});
 const event=new Event('paste',{bubbles:true,cancelable:true});
 Object.defineProperty(event,'clipboardData',{value:{getData:()=>'',items:[{kind:'file',type:'image/png',getAsFile:()=>png}],files:[]}});
 await act(async()=>{state.terminals[0].textarea.dispatchEvent(event);});
 await vi.waitFor(()=>expect(sockets[0].send.mock.calls.some(([data])=>data[0]==='7'&&JSON.parse(data.slice(1)).name==='image.png')).toBe(true));
 const uploads=sockets[0].send.mock.calls.filter(([data])=>data[0]==='7').map(([data])=>JSON.parse(data.slice(1)));
 expect(uploads[0]).toMatchObject({name:'image.png',size:4,chunk:0,totalChunks:1});
 expect(sockets[0].send.mock.calls.some(([data])=>data[0]==='5'||data[0]==='1')).toBe(false);
 await act(async()=>{sockets[0].onmessage({data:'d'+JSON.stringify({uploadId:uploads[0].uploadId,name:'image.png',chunk:0,received:4,done:true})});});
 expect(document.body.textContent).toContain('上传成功：image.png');
 expect(sockets[0].send.mock.calls.some(([data])=>data[0]==='7'&&JSON.parse(data.slice(1)).cancel)).toBe(false);
});

it('explains an empty or disallowed image paste instead of ignoring it',async()=>{
 const render=(files:boolean)=>root.render(<RealTerminal id="image-denied" writable files={files} visible locale="zh-CN"/>);
 await act(async()=>render(false));
 const png=new NodeFile([Uint8Array.from([1])],'',{type:'image/png'});
 const denied=new Event('paste',{bubbles:true,cancelable:true});
 Object.defineProperty(denied,'clipboardData',{value:{getData:()=>'',items:[{kind:'file',type:'image/png',getAsFile:()=>png}]}});
 await act(async()=>{state.terminals[0].textarea.dispatchEvent(denied);});
 expect(document.body.textContent).toContain('当前终端不能保存粘贴的图片');
 expect(sockets[0].send.mock.calls.some(([data])=>data[0]==='7')).toBe(false);
 await act(async()=>render(true));
 const empty=new Event('paste',{bubbles:true,cancelable:true});
 Object.defineProperty(empty,'clipboardData',{value:{getData:()=>'',items:[]}});
 await act(async()=>{state.terminals.at(-1).textarea.dispatchEvent(empty);});
 expect(document.body.textContent).toContain('剪贴板没有可粘贴的文本或图片');
});
