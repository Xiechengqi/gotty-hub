import {useEffect,useRef,useState} from 'react';
import {api} from './api';

export type UpgradeSource='sina'|'direct'|'custom';
function proxyPrefix(input:string){
 const raw=input.trim();
 if(raw.length>2048||!/^https:\/\/[^/]/i.test(raw)||/[\\\s\p{Cc}?#]/u.test(raw)||raw.split('/')[2].includes('@'))return '';
 try{
  const url=new URL(raw);
  if(url.username||url.password||url.href.length>2048)return '';
  return url.href.replace(/\/+$/,'');
 }catch{return ''}
}

type Settings={source:UpgradeSource;github_proxy_base_url?:string};
const path='/admin/upgrade-settings';

export function useUpgradeSettings(open:boolean){
 const [source,setSource]=useState<UpgradeSource>('direct');
 const [custom,setCustom]=useState('');
 const [saved,setSaved]=useState<Settings>();
 const [failed,setFailed]=useState(false);
 const [saving,setSaving]=useState(false);
 const [reload,setReload]=useState(0);
 const pending=useRef<Promise<Settings>|undefined>(undefined);
 const prefix=source==='custom'?proxyPrefix(custom):undefined;
 const dirty=source!==saved?.source||prefix!==saved?.github_proxy_base_url;

 useEffect(()=>{
  if(!open)return;
  let cancelled=false;
  setSaved(undefined);setFailed(false);
  // Reopening while a write is in flight must not restore an older value.
  const read=async()=>{
   await pending.current?.catch(()=>{});
   if(cancelled)return;
   try{
    const settings=await api<Settings>(path);
    if(cancelled)return;
    setSaved(settings);setSource(settings.source);setCustom(settings.github_proxy_base_url??'');
   }catch{if(!cancelled)setFailed(true)}
  };
  void read();
  return()=>{cancelled=true};
 },[open,reload]);

 async function save(next:UpgradeSource,url?:string){
  if(!saved||pending.current||url==='')return;
  if(saved.source===next&&saved.github_proxy_base_url===url)return;
  setSaving(true);setFailed(false);
  const request=api<Settings>(path,{source:next,...(url?{github_proxy_base_url:url}:{})},'PUT');
  pending.current=request;
  try{setSaved(await request)}catch{setFailed(true)}
  finally{pending.current=undefined;setSaving(false)}
 }

 function select(next:UpgradeSource){
  setSource(next);setFailed(false);
  void save(next,next==='custom'?proxyPrefix(custom):undefined);
 }
 function edit(value:string){setCustom(value);setFailed(false)}
 function flush(){if(dirty&&!saving)void save(source,prefix)}
 function retry(){if(saved)flush();else setReload(v=>v+1)}
 return {source,custom,prefix,select,edit,flush,retry,failed,saving,loading:!saved,ready:!!saved&&!dirty&&!saving};
}
