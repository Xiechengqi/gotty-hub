import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState, useRef, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { RiEyeLine, RiEyeOffLine, RiArrowRightLine, RiWifiOffLine, RiExpandDiagonalLine, RiCollapseDiagonalLine } from '@remixicon/react';
import { Button } from '@/components/base/buttons/button';
import { CloseButton } from '@/components/base/buttons/close-button';
import { Input } from '@/components/base/input/input';
import { Modal, ModalHeader, ModalBody } from '@/components/base/modal/modal';
import { InPlaceModal } from '@/components/base/modal/in-place-modal';
import { DirectionProvider } from '@/components/foundations/direction/direction';
import { cx } from '@/utils/cx';
import { initialLocale, translate, type MessageKey } from './i18n';
import '@/styles/globals.css';
import './app.css';
import {api,APIError,useAccount,type Account} from './api';
import {restoreSession} from './session';
import {AdminPanel} from './Admin';
import {type SettingsAction} from './SettingsMenu';
import {errorText} from './errors';
import {RealTerminal, type TerminalActions} from './terminal/Terminal';
import {PasteProgress} from './terminal/PasteProgress';
import {TerminalSettings} from './terminal/TerminalSettings';
import {useTerminalSettings} from './terminal/useTerminalSettings';
import {readAppearance} from './terminal/appearance';
import {DEFAULT_TAB_BAR_TRANSPARENCY, type SettingsSnapshot} from './terminal/settings';
import {BUILTIN_THEMES, displayOptions, type Appearance} from '@gotty/terminal-core/appearance';
import {WorkspaceBar} from './workspace/WorkspaceBar';
import {AddInstanceModal} from './workspace/AddInstanceModal';
import {DeleteInstanceDialog} from './workspace/DeleteInstanceDialog';
import {DeferredTerminal} from './terminal/DeferredTerminal';
import {TerminalAdmission} from './terminal/admission';
import {currentPreferences, forgetChromeSettings} from './layout';
import {emptyWorkspace, emptyView, groupFor, isGroup, openedUnits, tabIds} from './workspace/state';
import {useWorkspace, type WorkspaceSnapshot} from './workspace/useWorkspace';
import {WorkspacePages, type PaneInstance} from './workspace/WorkspaceControls';
import {SPLIT_MIN_WIDTH, SPLIT_VIEWPORT, terminalGrid} from './workspace/grid';
import {useInteractionSettings, type MobileKeyboardMode} from './workspace/interactionSettings';
import {useTabSwipe} from './workspace/useTabSwipe';
import {useVirtualKeyboard} from './terminal/virtual-keyboard/VirtualKeyboard';
import {computeOverlapShift} from './terminal/virtual-keyboard/keyboard-geometry';
import type {TerminalKeyboardTarget} from './terminal/virtual-keyboard/keyboard-controller';

type Group = 'production' | 'development' | 'personal';
type Instance = { status?: 'red'|'gray'|'yellow'|'green'; capabilities?: {write?:boolean;files?:boolean;asr?:boolean;controls?:boolean}; id: string; name: string; description: MessageKey; group: Group; online: boolean; role: 'owner' | 'operator' | 'observer'; host: string };
type Panel = '' | 'login' | 'password' | 'logout' | 'connect';
const demoInstances: Instance[] = [
  { id:'prod', name:'production-api', description:'prodDescription', group:'production', online:true, role:'owner', host:'ubuntu@api-01' },
  { id:'dev', name:'dev-workspace', description:'devDescription', group:'development', online:true, role:'operator', host:'developer@workspace' },
  { id:'build', name:'build-runner', description:'buildDescription', group:'development', online:true, role:'observer', host:'runner@build-02' },
  { id:'home', name:'home-server', description:'homeDescription', group:'personal', online:false, role:'owner', host:'user@home' },
  { id:'staging', name:'staging-preview', description:'stagingDescription', group:'production', online:true, role:'operator', host:'deploy@staging' },
];
const validUsername = (value: string) => /^[a-z0-9][a-z0-9_.-]{2,63}$/i.test(value.trim());
const passwordBytes = (value:string) => new TextEncoder().encode(value).length;

const preview=new URLSearchParams(location.search).get('preview')==='1';
function App() {
  useLayoutEffect(()=>window.hubBoot?.complete(),[]);
  const [instances,setInstances]=useState<Instance[]>(preview?demoInstances:[]);
  const [account,setAccount]=useState<Account|null>(null);
  const admission=useMemo(()=>new TerminalAdmission(),[account?.id]);
  const interaction = useInteractionSettings(preview ? 'preview' : account?.id);
  const mainRef = useRef<HTMLElement>(null);
  const terminalPreferences = useTerminalSettings(account?.id);
  const [previewSettings, setPreviewSettings] = useState<SettingsSnapshot>({revision: 0, settings: null});
  const displaySnapshot = preview ? previewSettings : terminalPreferences.snapshot;
  const [terminalSettingsOpen, setTerminalSettingsOpen] = useState(false);
  const [barPreview, setBarPreview] = useState<number | null>(null);
  const reportedAppearance = useRef<Record<string, Appearance>>({});
  useEffect(() => {setTerminalSettingsOpen(false); setBarPreview(null); reportedAppearance.current = {};}, [account?.id]);
  const [busy,setBusy]=useState(false);
  const [preferencesLoaded,setPreferencesLoaded]=useState(false);
  const [authLoading,setAuthLoading]=useState(!preview);
  const activeAccount=useRef<string|null>(null);
  const [workspaceError,setWorkspaceError]=useState('');
  const workspaceSync=useWorkspace(preview
    ? {units:demoInstances.map(i=>({id:i.id})),view:{...emptyView(),active:'prod'}}
    : emptyWorkspace(), error=>setWorkspaceError(errorText(error instanceof Error?error.message:String(error),locale)));
  const {workspace,current:workspaceRef}=workspaceSync;
  const instanceById=useMemo(()=>new Map(instances.map(i=>[i.id,i])),[instances]);
  const duplicateNames=useMemo(()=>{
    const counts=new Map<string,number>();
    for(const i of instances)counts.set(i.name,(counts.get(i.name)??0)+1);
    return counts;
  },[instances]);
  const [terminalActions,setTerminalActions]=useState<Record<string,TerminalActions>>({});
  const registerActions=useCallback((id:string,actions:TerminalActions|undefined)=>setTerminalActions(previous=>{
    const next={...previous};if(actions)next[id]=actions;else delete next[id];return next;
  }),[]);
  const focusSequence=useRef(0);
  const [focusTarget,setFocusTarget]=useState<{id:string;request:number}|null>(null);
  const requestTerminalFocus=useCallback((id:string)=>{if(id)setFocusTarget({id,request:++focusSequence.current});},[]);
  const focusHandled=useCallback((id:string,request:number)=>setFocusTarget(current=>current?.id===id&&current.request===request?null:current),[]);
  useEffect(()=>{
    if(!focusTarget)return;
    const timeout=setTimeout(()=>focusHandled(focusTarget.id,focusTarget.request),1600);
    return()=>clearTimeout(timeout);
  },[focusTarget,focusHandled]);
  const preferenceWrites=useRef<Promise<unknown>>(Promise.resolve());
  const preferenceRevision=useRef(0);
  const remembered=useRef<any>({});
  const [apiError,setApiError]=useState('');
  const [sessions,setSessions]=useState<{expires:number}[]>([]);
  const [layoutViewportFits,setLayoutViewportFits]=useState(()=>matchMedia(SPLIT_VIEWPORT).matches);
  useEffect(()=>{
    const query=matchMedia(SPLIT_VIEWPORT);
    const update=()=>setLayoutViewportFits(query.matches);
    query.addEventListener('change',update);
    update();
    return()=>query.removeEventListener('change',update);
  },[]);
  // Track the visual viewport app-wide so the workspace stays correctly sized
  // when mobile browser chrome collapses, even before any terminal mounts.
  useEffect(()=>{
    const vv=window.visualViewport;if(!vv)return;
    const update=()=>{
      if(Math.abs(vv.scale-1)>0.01)return;
      const style=document.documentElement.style;
      style.setProperty('--hub-viewport-height',`${vv.height}px`);
      style.setProperty('--hub-viewport-top',`${vv.offsetTop}px`);
    };
    update();vv.addEventListener('resize',update);vv.addEventListener('scroll',update);
    return()=>{vv.removeEventListener('resize',update);vv.removeEventListener('scroll',update);};
  },[]);
  function acceptAccount(value:Account|null){
    if(activeAccount.current!==(value?.id??null)){
      preferenceRevision.current++;
      setPreferencesLoaded(false);setWorkspaceError('');setInstances([]);workspaceSync.reset();setFocusTarget(null);setTerminalActions({});setDeleteTarget(null);remembered.current={};
      if(value)forgetChromeSettings(value.id);
    }
    activeAccount.current=value?.id??null;useAccount(value);setAccount(value);setAuthLoading(false);
  }
  function fail(error:unknown){setApiError(errorText(error instanceof Error?error.message:String(error),locale))}
  function requireLogin(suppressed:boolean){
    acceptAccount(null);setIpLogin(suppressed);setAdminOpen(false);setPanel('login');
  }
  useEffect(()=>{
    if(!preview)return restoreSession(acceptAccount,requireLogin);
  },[]);
  useEffect(()=>{
    if(preview||!account)return;
    let events:EventSource;
    let cancelRecovery:(()=>void)|undefined;
    let reconnect:ReturnType<typeof setTimeout>|undefined;
    let ready=false,disposed=false,revision=0;
    let latestRows:Instance[]|undefined;
    const update=(rows:Instance[])=>{
      const mapped:Instance[]=rows.map(i=>({...i,host:i.name,description:'terminalPreview',group:'personal'}));
      setInstances(mapped);
      return mapped;
    };
    const retry=()=>workspaceSync.sync();
    Promise.all([api<Instance[]>('/instances'),api<Record<string,unknown>>('/me/preferences'),api<WorkspaceSnapshot>('/me/workspace')]).then(([rows,prefs,snapshot])=>{
      if(disposed)return;
      remembered.current=currentPreferences(prefs);
      if(prefs.locale==='zh-CN'||prefs.locale==='en-US')setLocale(prefs.locale);
      const mapped=update(latestRows??rows);
      const active=workspaceSync.restore(account.id,prefs,snapshot,mapped.map(i=>i.id),mapped.find(i=>i.online)?.id??'');
      ready=true;setPreferencesLoaded(true);requestTerminalFocus(active);
      workspaceSync.sync(revision);
    }).catch(error=>{if(!disposed)fail(error)});
    const onInstances=(event:Event)=>{
      try{
        latestRows=JSON.parse((event as MessageEvent).data) as Instance[];
        if(ready){
          const previous=workspaceRef.current.view.active;
          workspaceSync.reconcile(update(latestRows).map(i=>i.id));
          if(previous!==workspaceRef.current.view.active)requestTerminalFocus(workspaceRef.current.view.active);
        }
      }catch(error){fail(error)}
    };
    const onWorkspace=(event:Event)=>{
      revision=Number((event as MessageEvent).data);
      if(ready&&Number.isSafeInteger(revision))workspaceSync.sync(revision);
    };
    const connect=()=>{
      events=new EventSource('/api/v1/events');
      events.addEventListener('instances',onInstances);
      events.addEventListener('workspace',onWorkspace);
      events.onerror=()=>{
        // A proxy error can permanently close EventSource. Own the retry so
        // only one session check or event stream is active at a time.
        if(disposed)return;
        events.close();
        reconnect=setTimeout(()=>{
          cancelRecovery=restoreSession(value=>{
            if(value.boot_id!==account.boot_id){location.reload();return}
            if(value.csrf!==account.csrf||value.id!==account.id)acceptAccount(value);
            if(value.id===account.id)connect();
          },requireLogin);
        },500);
      };
    };
    connect();
    window.addEventListener('online',retry);
    window.addEventListener('focus',retry);
    return()=>{
      disposed=true;events.close();cancelRecovery?.();clearTimeout(reconnect);setPreferencesLoaded(false);
      window.removeEventListener('online',retry);window.removeEventListener('focus',retry);
    };
  },[account?.id]);

  const [locale,setLocale] = useState(initialLocale);
  // Application-owned virtual keyboard: one instance typed into whichever
  // terminal is active. Targets register per terminal; the geometry sync
  // shifts occluded pane content up without resizing the terminal grid, so
  // the PTY never receives a SIGWINCH from keyboard use.
  const keyboardTargets = useRef(new Map<string, TerminalKeyboardTarget>());
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const activeTerminalRef = useRef('');
  const syncKeyboardGeometry = useCallback((panel?: HTMLElement | null) => {
    const element = panel ?? keyboardRef.current?.element ?? null;
    const open = !!(element && keyboardRef.current?.isOpen());
    const keyboardRect = open ? element!.getBoundingClientRect() : null;
    for (const target of keyboardTargets.current.values()) {
      const host = target.host?.();
      if (!host || !target.setKeyboardShift) continue;
      const visual = host.getBoundingClientRect();
      if (visual.height <= 0) {target.setKeyboardShift(0); continue;}
      // getBoundingClientRect includes the applied transform; undo it so the
      // shift is computed against the pane's true layout position.
      const applied = target.keyboardShift?.() ?? 0;
      const base = {top: visual.top + applied, bottom: visual.bottom + applied, left: visual.left, right: visual.right, height: visual.height};
      target.setKeyboardShift(keyboardRect ? computeOverlapShift(base, keyboardRect) : 0);
    }
  }, []);
  const registerKeyboardTarget = useCallback((id: string, target: TerminalKeyboardTarget | undefined) => {
    if (target) keyboardTargets.current.set(id, target);
    else keyboardTargets.current.delete(id);
    syncKeyboardGeometry();
  }, [syncKeyboardGeometry]);
  const keyboardRef = useVirtualKeyboard({
    account: preview ? 'preview' : account?.id,
    prefs: interaction.keyboardPrefs,
    getTarget: () => {
      const target = activeTerminalRef.current ? keyboardTargets.current.get(activeTerminalRef.current) : undefined;
      return target ?? null;
    },
    locale,
    onGeometryChange: panel => syncKeyboardGeometry(panel),
    onVisibilityChange: open => {setKeyboardOpen(open); syncKeyboardGeometry();},
    onPrefsChange: update => {try {interaction.updateKeyboardPrefs(update);} catch { /* Preview and signed-out sessions keep prefs in memory only. */ }},
  });
  const toggleKeyboard = useCallback(() => {keyboardRef.current?.toggle();}, [keyboardRef]);
  const switchKeyboardMode = useCallback((mode: MobileKeyboardMode) => {
    try {interaction.updateKeyboardPrefs({mode});} catch { /* See onPrefsChange. */ }
    if (mode === 'system') keyboardRef.current?.close('mode');
  }, [interaction, keyboardRef]);
  useEffect(() => {
    const sync = () => syncKeyboardGeometry();
    window.addEventListener('resize', sync);
    window.visualViewport?.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('resize', sync);
      window.visualViewport?.removeEventListener('resize', sync);
    };
  }, [syncKeyboardGeometry]);
  // Pane layout, zoom, paging and connection changes all move terminal rects;
  // resyncing after every render keeps the occlusion shift exact at the cost
  // of a handful of getBoundingClientRect calls.
  useEffect(() => {syncKeyboardGeometry();});
  const t = (key: MessageKey) => translate(locale,key);
  const opened=useMemo(()=>openedUnits(workspace.units).flatMap(tabIds),[workspace.units]);
  const [adminOpen,setAdminOpen]=useState(false);
  const [panel,setPanel] = useState<Panel>('');
  const [deleteTarget,setDeleteTarget] = useState<{id:string;name:string}|null>(null);
  const [paneZoom,setPaneZoom] = useState<{account:string|null;group:string;id:string}>();
  const terminalsRef=useRef<HTMLDivElement>(null);
  const panePointerType=useRef('mouse');
  const [workspaceSize,setWorkspaceSize]=useState({width:0,height:0});
  useLayoutEffect(()=>{
    const element=terminalsRef.current;if(!element)return;
    const measure=()=>{
      const {clientWidth:width,clientHeight:height}=element;
      setWorkspaceSize(previous=>previous.width===width&&previous.height===height?previous:{width,height});
    };
    measure();const observer=new ResizeObserver(measure);observer.observe(element);return()=>observer.disconnect();
  },[]);
  const active=workspace.view.active;
  activeTerminalRef.current = active;
  // Switching the input target mid-composition must not leak one terminal's
  // pinyin into another.
  const compositionActive = useRef('');
  useEffect(() => {
    if (compositionActive.current && compositionActive.current !== active) keyboardRef.current?.cancelComposition();
    compositionActive.current = active;
  }, [active, keyboardRef]);
  // Saving settings with the system keyboard mode must retire an open panel
  // even though the save path bypasses the long-press mode switch.
  useEffect(() => {
    if (interaction.keyboardPrefs.mode === 'system') keyboardRef.current?.close('mode');
  }, [interaction.keyboardPrefs.mode, keyboardRef]);
  const wide=layoutViewportFits&&workspaceSize.width>=SPLIT_MIN_WIDTH;
  const group=wide?groupFor(workspace.units,active):undefined;
  const grid=group?terminalGrid(group.members.length,workspaceSize.width,workspaceSize.height,
    displaySnapshot.settings?.fontSize??14,workspace.view.pagedGroups.includes(group.id)):undefined;
  const splitColors=grid?displayOptions({},BUILTIN_THEMES,{
    theme:displaySnapshot.settings?.theme??readAppearance(active).theme,
  }).theme:undefined;
  const page=group&&grid?Math.floor(group.members.indexOf(active)/grid.capacity):0;
  const pages=group&&grid?Math.ceil(group.members.length/grid.capacity):1;
  const visibleIds=new Map((group&&grid?group.members.slice(page*grid.capacity,(page+1)*grid.capacity):[active]).map((id,index)=>[id,index]));
  const zoomedId=paneZoom&&paneZoom.account===(account?.id??null)&&paneZoom.group===group?.id
    &&paneZoom.id===active&&visibleIds.has(paneZoom.id)&&instanceById.has(paneZoom.id)?paneZoom.id:undefined;
  useLayoutEffect(()=>{if(paneZoom&&!zoomedId)setPaneZoom(undefined);},[paneZoom,zoomedId]);
  function restorePane(){setPaneZoom(undefined);requestTerminalFocus(workspaceRef.current.view.active);}
  function togglePaneZoom(id:string){
    if(!group||!visibleIds.has(id))return;
    if(zoomedId===id){restorePane();return;}
    workspaceSync.select(id,wide);
    setPaneZoom({account:account?.id??null,group:group.id,id});
    requestTerminalFocus(id);
  }
  function paneZoomDoubleClick(event:React.MouseEvent<HTMLDivElement>,id:string){
    if(!group||event.button!==0||panePointerType.current!=='mouse')return;
    const target=event.target instanceof Element?event.target:null;
    if(!target?.closest('.terminal-pane-content'))return;
    if(target.closest('button,input,textarea,select,a,[contenteditable=true],.terminal-toolbar,.workspace-pages'))return;
    event.preventDefault();
    event.stopPropagation();
    togglePaneZoom(id);
  }
  const swipeHint=useTabSwipe(mainRef,{account:preview?'preview':account?.id,
    enabled:!zoomedId&&interaction.tabSwipe&&(preview||!!account&&preferencesLoaded)&&opened.length>1,
    workspace,expandedSplits:wide,onSelect:activateInstance});
  useEffect(()=>{
    if(wide&&group)workspaceSync.select(active,true);
  },[wide,group?.id,active]);
  useLayoutEffect(()=>{
    if(!wide)workspaceSync.initializeCompactOrder();
  },[wide,opened]);
  useEffect(()=>{
    if(preview||!account||!preferencesLoaded)return;
    const id=account.id;
    const saveRevision=++preferenceRevision.current;
    const preferences={...remembered.current,locale};
    const timeout=setTimeout(()=>{
      preferenceWrites.current=preferenceWrites.current.catch(()=>{}).then(async()=>{
        if(activeAccount.current!==id||preferenceRevision.current!==saveRevision)return;
        await api('/me/preferences',preferences,'PUT');
        if(activeAccount.current===id)remembered.current=preferences;
      }).catch(error=>{if(activeAccount.current===id)fail(error)});
    },600);
    return()=>clearTimeout(timeout);
  },[account?.id,preferencesLoaded,locale]);
  const [terminalStates,setTerminalStates] = useState<Record<string,'red'|'gray'|'yellow'|'green'>>(()=>Object.fromEntries(instances.filter(i=>i.online).map(i=>[i.id,'gray'])));
  useEffect(()=>{
    // Only accept status from the registered instance frame and its actual origin.
    const message=(event:MessageEvent)=>{
      if(event.data?.type!=='gotty-favicon'||!['red','gray','yellow','green'].includes(event.data.color))return;
      const frame=Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[data-instance-id]')).find(frame=>frame.contentWindow===event.source);
      if(!frame||event.origin!==new URL(frame.src,location.href).origin)return;
      const id=frame.dataset.instanceId!;
      setTerminalStates(states=>({...states,[id]:event.data.color}));
    };
    window.addEventListener('message',message);
    return()=>{window.removeEventListener('message',message)};
  },[]);

  function statusIcon(id:string){
    if(!instanceById.get(id)?.online)return <span className="terminal-offline" role="img" aria-label={t('offline')} title={t('offline')}><RiWifiOffLine aria-hidden="true"/></span>;
    const color=(preview?terminalStates[id]:instanceById.get(id)?.status)??'gray';
    const label=t(({red:'statusViewing',gray:'statusIdle',yellow:'statusRunning',green:'statusAttention'} as const)[color]);
    return <img className="terminal-status" data-state={color} src={`/gotty-status/${color}.svg`} alt={label} title={label}/>;
  }
  const [notice,setNotice] = useState<MessageKey|null>(null);
  const [username,setUsername] = useState('');
  const [authMode,setAuthMode] = useState<'login'|'register'|'recover'>(()=>new URLSearchParams(location.search).get('auth')==='register'?'register':'login');
  const [ipLogin,setIpLogin] = useState(false);
  async function enterByIp(){
    setError(null);setApiError('');setBusy(true);
    try{
      const value=await api<Account>('/auth/auto-login',{manual:true});
      acceptAccount(value);setPanel('');setPassword('');
    }catch(error){fail(error)}finally{setBusy(false)}
  }
  const [password,setPassword] = useState('');
  const [confirmation,setConfirmation] = useState('');
  const [showPassword,setShowPassword] = useState(false);
  const [error,setError] = useState<MessageKey|null>(null);

  useEffect(()=>{
    document.documentElement.lang=locale;
    document.title=locale==='zh-CN'?'GoTTY Hub · 终端工作台':'GoTTY Hub · Terminal workspace';
    try{localStorage.setItem('gotty-hub.locale',locale)}catch{}
  },[locale]);
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(null),4500);return()=>clearTimeout(timer)},[notice]);
  function activateInstance(id:string,focus=true){workspaceSync.select(id,wide);if(focus)requestTerminalFocus(id);}
  function focusPane(id:string){if(visibleIds.has(id))workspaceSync.select(id,wide);}
  function requestDelete(id:string){
    const instance=instances.find(i=>i.id===id);
    if(instance?.role==='owner')setDeleteTarget({id,name:paneInstance(instance).label});
  }
  async function deleteInstance(id:string){
    if(instances.find(i=>i.id===id)?.role!=='owner')throw Error('forbidden');
    const accountId=activeAccount.current;
    if(!preview)await api(`/instances/${encodeURIComponent(id)}/binding`,{},'DELETE');
    if(activeAccount.current!==accountId)return;
    setInstances(current=>current.filter(i=>i.id!==id));
    workspaceSync.reconcile(instances.filter(other=>other.id!==id).map(other=>other.id));
  }
  function showPanel(value:Panel){if(value==='logout'&&!preview&&account)api<{sessions:{expires:number}[]}>('/me/sessions').then(v=>setSessions(v.sessions)).catch(fail);setApiError('');setNotice(null);setPanel(value);setError(null);setPassword('');setConfirmation('');setShowPassword(false);setAuthMode('login')}
  function closePanel(){if(!preview&&!account)return;setPanel('');setPassword('');setConfirmation('');setError(null)}
  async function savePassword(){
    if(passwordBytes(password)<(account?.is_admin?1:12)||passwordBytes(password)>256||!password.trim()){setError('passwordMissing');return}
    if(password!==confirmation){setError('passwordMismatch');return}
    if(preview){closePanel();setNotice('passwordSaved');return}
    setBusy(true);setApiError('');try{acceptAccount(await api<Account>('/me/password',{password},'PUT'));setPassword('');setConfirmation('');closePanel()}catch(error){fail(error)}finally{setBusy(false)}
  }
  async function signOut(path:string,method?:string){
    if(preview){closePanel();setNotice('signOutPreview');return}
    setBusy(true);setApiError('');
    try{
      await api(path,{},method);acceptAccount(null);setInstances([]);setAuthMode('login');setPanel('login');
      try{await api<Account>('/auth/auto-login',{manual:false});}catch(error){if(error instanceof APIError&&error.code==='auto_login_suppressed')setIpLogin(true)}
    }catch(error){fail(error)}finally{setBusy(false)}
  }
  function settings(action:SettingsAction){if(action==='terminal'){setTerminalSettingsOpen(true)}else if(action==='console'){setApiError('');setAdminOpen(true)}else showPanel(action)}
  async function submitAuth(){
    setError(null);setApiError('');
    if(!validUsername(username)){setError('invalidUsername');return}
    if(!password.trim()||passwordBytes(password)>256||(authMode==='register'&&passwordBytes(password)<12)){setError('passwordMissing');return}
    if(preview){setNotice('loginDone');setPassword('');return}
    setBusy(true);
    try{
      const value=await api<Account>(authMode==='register'?'/auth/register':'/auth/password/login',{username:username.trim(),password});
      acceptAccount(value);setPanel('');setPassword('');
      const url=new URL(location.href);url.searchParams.delete('auth');history.replaceState(null,'',url);
    }catch(error){fail(error)}finally{setBusy(false)}
  }
  function terminal(i:Instance){if(!preview)return <RealTerminal key={i.id} id={i.id} writable={i.role!=='observer'&&i.capabilities?.write===true} asr={i.capabilities?.asr===true} files={i.capabilities?.files===true} owner={i.role==='owner'} controls={i.capabilities?.controls===true} onActions={registerActions} visible={visibleIds.has(i.id)} compactSplit={!wide && !!groupFor(workspace.units, i.id)} focused={active===i.id} admission={admission} focusRequest={focusTarget?.id===i.id?focusTarget.request:0} onFocusHandled={focusHandled} locale={locale} settings={displaySnapshot.settings} mobileKeyboardMode={interaction.keyboardPrefs.mode} keyboardOpen={keyboardOpen} onToggleKeyboard={toggleKeyboard} onSwitchKeyboardMode={switchKeyboardMode} onKeyboardTarget={registerKeyboardTarget} instanceName={i.name} onAppearance={value => {reportedAppearance.current[i.id] = value;}}/>;return <section className="terminal-panel dark" key={i.id}>
    <div className="terminal-heading text-caption-1-regular"><span className="terminal-host"><span className="status-dot"/>{i.host}</span><span>{t(i.role==='observer'?'readOnly':'writable')} · {t('demo')}</span></div>
    <div className="terminal-output" dir="ltr"><p className="text-text-tertiary">{t('connectedDemo')}</p><p className="text-text-tertiary">{t('terminalPreview')}</p><br/><p><span className="terminal-prompt">{i.host}</span><span className="text-text-tertiary"> ~ % </span>gotty --version</p><p>GoTTY · web terminal</p><br/><p><span className="terminal-prompt">{i.host}</span><span className="text-text-tertiary"> ~ % </span><span className="cursor"/></p></div>
    <div className="terminal-keys">{['Esc','Ctrl','Tab','↑','↓','←','→','⌨'].map(k=><Button key={k} variant="secondary" onClick={()=>setNotice('keyNotice')}>{k}</Button>)}</div>
  </section>}
  function paneInstance(i:Instance):PaneInstance{
    const duplicate=(duplicateNames.get(i.name)??0)>1;
    return {id:i.id,name:i.name,label:duplicate?i.name+' · '+i.id.slice(0,8):i.name,online:i.online,writable:i.role!=='observer'&&(preview||i.capabilities?.write===true),owner:i.role==='owner',icon:statusIcon(i.id)};
  }
  const paneInstances=new Map(instances.map(i=>[i.id,paneInstance(i)]));
  const passwordFields = <><div className="password-field"><Input label={t('newPassword')} type={showPassword?'text':'password'} autoComplete="new-password" value={password} onChange={v=>{setPassword(v);setError(null)}}/><Button className="password-toggle quiet-button" variant="ghost" iconOnly leadingIcon={showPassword?RiEyeOffLine:RiEyeLine} aria-label={t(showPassword?'hidePassword':'showPassword')} onClick={()=>setShowPassword(!showPassword)}/></div><Input label={t('confirmPassword')} type={showPassword?'text':'password'} autoComplete="new-password" value={confirmation} onChange={v=>{setConfirmation(v);setError(null)}}/></>;
  const errorMessage = (error||apiError)&&<p className="text-body-regular text-text-error-primary" role="alert">{error?t(error):apiError}</p>;
  return <DirectionProvider locale={locale}><div className={cx("app",(authLoading||!!account&&(!preferencesLoaded||terminalPreferences.loading))&&"workspace-loading")}>
    <div className="workspace-loading-status text-body-regular" role="status">{apiError || (locale==='zh-CN'?'正在加载工作区…':'Loading workspace…')}{apiError&&<Button variant="secondary" onClick={()=>location.reload()}>{t('refreshPage')}</Button>}</div>
    <main ref={mainRef} className="main">
      <WorkspaceBar key={account?.id||'preview'} workspace={workspace} instances={paneInstances} actions={terminalActions} locale={locale} wide={wide} blocked={!!zoomedId}
        transparency={barPreview ?? displaySnapshot.settings?.tabBarTransparency ?? DEFAULT_TAB_BAR_TRANSPARENCY} lightTerminal={['paper','light'].includes(displaySnapshot.settings?.theme || reportedAppearance.current[active]?.theme || 'nord')}
        onLocale={()=>setLocale(locale==='zh-CN'?'en-US':'zh-CN')}
        accountName={preview?t('demoAccount'):account?.username} admin={!!account?.is_admin} authenticated={preview||!!account} onLogin={()=>showPanel('login')} onSettings={settings}
        onSelect={activateInstance} onDelete={requestDelete} onConnect={()=>showPanel('connect')}
        onEdit={(action,selected)=>wide&&workspaceSync.edit(action,selected)} onPageMode={(id,paged)=>{if(wide)workspaceSync.pageMode(id,paged);}}
        onReorder={wide?workspaceSync.reorderWide:workspaceSync.reorderCompact}
        onFocus={()=>requestTerminalFocus(workspaceRef.current.view.active)}/>
      <div className="workspace">
        <div ref={terminalsRef} className={cx('terminals',!!group&&'split-grid')} style={grid&&splitColors?{
          gridTemplateColumns:`repeat(${grid.columns},minmax(0,1fr))`,
          gridTemplateRows:`repeat(${grid.rows},minmax(0,1fr))`,gap:grid.gap,
          '--color-terminal-background':splitColors.background,
          '--color-terminal-foreground':splitColors.foreground,
        } as CSSProperties:undefined}>
          {opened.length?opened.map(id=>{
            const instance=instanceById.get(id);
            const info=paneInstances.get(id);
            if(!instance||!info)return null;
            const cell=visibleIds.get(id);
            const visible=cell!==undefined;
            const row=visible&&grid?Math.floor(cell/grid.columns)+1:1;
            const column=visible&&grid?cell%grid.columns+1:1;
            const zoomed=zoomedId===id;
            const zoomLabel=t(zoomed?'restoreSplit':'enlargeTerminal');
            return <InPlaceModal key={id} isOpen={zoomed} id={'terminal-pane-'+id} className="terminal-slot" role="region" aria-label={info.label}
              data-instance-id={id} data-focused={visible&&active===id} data-top-row={row===1}
              data-pane-zoomed={zoomed||undefined} inert={!!zoomedId&&!zoomed}
              style={grid&&!zoomed?{gridColumn:column,gridRow:row}:undefined} hidden={!visible}
              onFocusCapture={()=>focusPane(id)} onPointerDownCapture={event=>{panePointerType.current=event.pointerType;focusPane(id);}}
              onDoubleClickCapture={event=>paneZoomDoubleClick(event,id)}>
              <div className="terminal-pane-content">
                {group&&visible&&<Button variant="ghost" size="xs" className="pane-identity text-caption-1-semibold"
                  aria-label={zoomLabel+' · '+info.label} title={zoomLabel} aria-pressed={zoomed}
                  trailingIcon={zoomed?RiCollapseDiagonalLine:RiExpandDiagonalLine} onClick={event=>{if(event.detail!==2)togglePaneZoom(id)}}>
                  {info.online ? info.icon : <span className="pane-offline-dot" role="img" aria-label={t('offline')}/>}
                  <bdi className="pane-name" aria-hidden="true">{info.label}{info.online&&!info.writable&&' · '+t('readOnly')}</bdi>
                </Button>}
                {instance.online?<DeferredTerminal visible={visible}>{terminal(instance)}</DeferredTerminal>:<div className="terminal-empty">{info.label} · {t('offline')}</div>}
              </div>
              {zoomed&&<><CloseButton size="md" className="pane-zoom-close" aria-label={t('restoreSplit')} title={t('restoreSplit')}
                onPointerDown={event=>event.preventDefault()} onClick={restorePane}/><PasteProgress locale={locale}/></>}
            </InPlaceModal>;
          }):<div className="terminal-empty text-body-regular">{t('noOpenTerminals')}</div>}
          {group&&grid&&pages>1&&<WorkspacePages page={page} pages={pages} locale={locale} blocked={!!zoomedId} onChange={next=>activateInstance(group.members[next*grid.capacity])}/>}
          {zoomedId&&<div className="pane-zoom-backdrop" aria-hidden="true"
            onPointerDown={event=>{event.preventDefault();event.stopPropagation();}}
            onClick={event=>{event.stopPropagation();restorePane();}}
            onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();event.stopPropagation();}}/>}
        </div>
      </div>
    </main>
    <Modal isOpen={panel==='login'} onOpenChange={v=>{if(!v)closePanel()}} size="md" className="auth-modal" overlayClassName="auth-overlay">
      <ModalHeader title={t(authMode==='recover'?'resetTitle':authMode==='register'?'registerTitle':'loginTitle')} description={t(authMode==='recover'?'resetDescription':authMode==='register'?'registerDescription':'loginDescription')} closeLabel={t('close')}/>
      <ModalBody>{authMode==='recover'?<div className="auth-form"><p className="text-body-regular text-text-secondary">{t('resetInstructions')}</p><Button variant="secondary" onClick={()=>{setAuthMode('login');setError(null);setApiError('')}}>{t('backLogin')}</Button></div>:<form className="auth-form" onSubmit={e=>{e.preventDefault();if(!busy)submitAuth()}}>
        <>
          <Input label={t('username')} autoComplete="username" value={username} onChange={v=>{setUsername(v);setError(null)}} hint={authMode==='register'?t('usernameHint'):undefined} isRequired/>
          <div className="password-field"><Input label={t('password')} type={showPassword?'text':'password'} autoComplete={authMode==='register'?'new-password':'current-password'} value={password} onChange={v=>{setPassword(v);setError(null)}} isRequired/><Button className="password-toggle quiet-button" variant="ghost" iconOnly leadingIcon={showPassword?RiEyeOffLine:RiEyeLine} aria-label={t(showPassword?'hidePassword':'showPassword')} onClick={()=>setShowPassword(!showPassword)}/></div>
          {authMode==='register'&&<p className="text-caption-1-regular text-text-secondary">{t('registrationPasswordHint')}</p>}{errorMessage}<Button className="primary-action auth-submit" disabled={busy} type="submit" trailingIcon={RiArrowRightLine}>{t(authMode==='register'?'register':'login')}</Button>
          {ipLogin&&authMode==='login'&&<Button variant="secondary" className="auth-submit" disabled={busy} type="button" onClick={enterByIp}>{t('ipLogin')}</Button>}
          <div className="auth-links"><Button variant="ghost" className="quiet-button" onClick={()=>{setAuthMode(authMode==='register'?'login':'register');setError(null);setApiError('');setPassword('')}}>{t(authMode==='register'?'haveAccount':'createAccount')}</Button><Button variant="ghost" className="quiet-button" onClick={()=>{setAuthMode('recover');setError(null);setApiError('');setPassword('')}}>{t('forgot')}</Button></div>
        </>
        {preview&&<p className="auth-footnote text-caption-1-regular">{t('demoAuth')}</p>}
      </form>}</ModalBody>
    </Modal>
    <Modal isOpen={panel==='password'} onOpenChange={v=>{if(!v)closePanel()}} size="md" className="auth-modal" overlayClassName="auth-overlay">
      <ModalHeader title={t('changePassword')} description={t('changePasswordDescription')} closeLabel={t('close')}/>
      <ModalBody><form className="auth-form" onSubmit={e=>{e.preventDefault();if(!busy)void savePassword()}}>
        <div className="account-identity"><span className="avatar">{preview?'D':account?.username.slice(0,1).toUpperCase()}</span><p className="text-body-medium break-all">{preview?t('demoAccount'):account?.username}</p></div>
        {passwordFields}<p className="text-caption-1-regular text-text-secondary">{t('passwordHint')}</p>{errorMessage}
        <Button className="primary-action auth-submit" disabled={busy} type="submit">{t('setPassword')}</Button>
      </form></ModalBody>
    </Modal>
    <Modal isOpen={panel==='logout'} onOpenChange={v=>{if(!v)closePanel()}} size="md" className="auth-modal" overlayClassName="auth-overlay">
      <ModalHeader title={t('logout')} description={t('logoutDescription')} closeLabel={t('close')}/>
      <ModalBody><div className="auth-form">
        {!preview&&<p className="text-body-regular text-text-secondary">{t('activeSessions')}: {sessions.length}</p>}{errorMessage}
        <Button className="auth-submit" variant="secondary" disabled={busy} onClick={()=>void signOut('/auth/logout')}>{t('signOutCurrent')}</Button>
        <Button className="auth-submit" variant="danger" disabled={busy} onClick={()=>void signOut('/me/sessions','DELETE')}>{t('signOutAll')}</Button>
      </div></ModalBody>
    </Modal>
    <AddInstanceModal open={panel==='connect'} onClose={closePanel} address={account?.hub_address ?? location.origin} username={preview?'owner':account?.username ?? ''} closed={workspace.units.flatMap(unit=>{const instance=!isGroup(unit)&&unit.hidden&&paneInstances.get(unit.id);return instance?[instance]:[];})} onReopen={id=>{workspaceSync.select(id,wide,true);requestTerminalFocus(id);}} locale={locale}/>
    <DeleteInstanceDialog key={'delete:'+(account?.id||'preview')} instance={deleteTarget} canDelete={instances.some(i=>i.id===deleteTarget?.id&&i.role==='owner')} locale={locale} onDelete={deleteInstance} onClose={()=>{setDeleteTarget(null);requestTerminalFocus(workspaceRef.current.view.active);}}/>
    <TerminalSettings key={account?.id || 'preview'} open={terminalSettingsOpen && (!!account || preview)} onClose={() => setTerminalSettingsOpen(false)} onPreviewTransparency={setBarPreview} snapshot={displaySnapshot} legacy={reportedAppearance.current[active] || readAppearance(active)} locale={locale} loading={terminalPreferences.loading} loadError={terminalPreferences.error} tabSwipe={interaction.tabSwipe} defaultTabSwipe={interaction.defaultTabSwipe} keyboardPrefs={interaction.keyboardPrefs} onSave={async (settings, revision, tabSwipe, keyboard) => {if (preview) setPreviewSettings({settings, revision: revision + 1}); else await terminalPreferences.save(settings, revision); interaction.saveTabSwipe(tabSwipe); interaction.updateKeyboardPrefs(keyboard);}}/>
    {account?.is_admin&&<AdminPanel open={adminOpen} onClose={()=>setAdminOpen(false)} locale={locale}/>}
    {workspaceError&&<div className="notice workspace-save-error">
      <span className="text-body-2-regular" role="alert">{workspaceError}</span>
      <Button size="xs" variant="secondary" onClick={()=>{setWorkspaceError('');workspaceSync.sync();}}>{locale==='zh-CN'?'重试':'Retry'}</Button>
      <Button size="xs" variant="ghost" onClick={()=>setWorkspaceError('')}>{t('close')}</Button>
    </div>}
    {notice&&!workspaceError&&<div className="notice text-body-regular" role="status">{t(notice)}</div>}
    {swipeHint&&<div className="tab-swipe-hint rounded-xl border border-border-button-default bg-background-primary-default px-4 py-2 text-body-2-medium text-text-primary" role="status">{swipeHint.slice(0,3).map(id=>paneInstances.get(id)?.label).filter(Boolean).join(' | ')}{swipeHint.length>3&&' +'+(swipeHint.length-3)}</div>}
  </div>{!zoomedId&&<PasteProgress locale={locale}/>}</DirectionProvider>;
}
const mount=()=>createRoot(document.getElementById('root')!, {
  onUncaughtError:()=>window.hubBoot?.fail(),
}).render(<React.StrictMode><App/></React.StrictMode>);
if(window.hubBoot)window.hubBoot.run(mount);else mount();
