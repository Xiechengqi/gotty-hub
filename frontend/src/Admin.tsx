import {useEffect,useRef,useState} from 'react';
import {Modal,ModalHeader,ModalBody} from '@/components/base/modal/modal';
import {Button} from '@/components/base/buttons/button';
import {Input} from '@/components/base/input/input';
import {ScrollFade,useScrollFade} from '@/components/foundations/scroll-fade/scroll-fade';
import {api} from './api';
import {useUpgradeSettings,type UpgradeSource} from './useUpgradeSettings';
import {errorText} from './errors';
type Stats={users:number;instances:number;online:number;sessions:number;offline:number;uptime_seconds:number;version:string;revision:string};
type IpRules={rules:{id:string;cidr:string;username:string;created:number}[];client_ip:string|null;match:string|null};
type Update={id:string;active:boolean;cancellable:boolean;stage:string;target:string;downloaded:number;total:number;source?:string;error?:string};
export function AdminPanel({open,onClose,locale}:{open:boolean;onClose:()=>void;locale:string}){
 const zh=locale==='zh-CN';const tr=(cn:string,en:string)=>zh?cn:en;
 const [tab,setTab]=useState<'dashboard'|'system'|'logs'|'access'>('dashboard');
 const [ipRules,setIpRules]=useState<IpRules|null>(null);
 const [ruleCidr,setRuleCidr]=useState('');const [ruleUser,setRuleUser]=useState('');
 const [stats,setStats]=useState<Stats|null>(null);const [logs,setLogs]=useState('');const [update,setUpdate]=useState<Update|null>(null);
 const [release,setRelease]=useState<{latest:string;version:string;revision:string}|null>(null);
 const [error,setError]=useState('');const [notice,setNotice]=useState('');const [busy,setBusy]=useState(false);const [confirm,setConfirm]=useState<'restart'|'upgrade'|null>(null);
 const updateVersion=useRef(0);
 const cancelling=tab==='system'&&update?.stage==='cancelling';
 function applyUpdate(next:Update){
  // A poll started before an upgrade or cancellation must not undo its response.
  updateVersion.current++;
  setUpdate(next);
  if(next.active)setConfirm(null);
 }
 const proxy=useUpgradeSettings(open&&tab==='system');
 const {source,custom,prefix}=proxy;
 const invalidProxy=prefix==='';
 const downloadLabel=source==='direct'?tr('不使用（直连）','None (direct)'):source==='sina'?'https://sina.dev':prefix;
 const fade=useScrollFade();
 useEffect(()=>{if(!open)return;let cancelled=false;let loading=false;
  async function refresh(){if(loading)return;loading=true;
   const version=updateVersion.current;
   try{
    const [stats,update]=await Promise.all([api<Stats>('/admin/dashboard'),api<Update>('/admin/upgrade')]);
    const log=tab==='logs'?await api<{text:string}>('/admin/logs'):null;
    const rules=tab==='access'?await api<IpRules>('/admin/ip-rules'):null;
    if(!cancelled&&version===updateVersion.current){setStats(stats);applyUpdate(update);if(log)setLogs(log.text);if(rules)setIpRules(rules);setError('')}
   }catch(e){if(!cancelled&&version===updateVersion.current)setError(errorText(e instanceof Error?e.message:String(e),locale))}finally{loading=false}
  }
  void refresh();const timer=setInterval(refresh,cancelling?500:3000);return()=>{cancelled=true;clearInterval(timer)};
 },[open,tab,locale,cancelling]);
 async function check(){setBusy(true);setError('');try{setRelease(await api('/admin/version?source='+source))}catch(e){setError(errorText(e instanceof Error?e.message:String(e),locale))}finally{setBusy(false)}}
 async function addRule(){setBusy(true);setError('');setNotice('');try{
  await api('/admin/ip-rules',{cidr:ruleCidr.trim(),username:ruleUser.trim()});
  setRuleCidr('');setRuleUser('');
  setIpRules(await api<IpRules>('/admin/ip-rules'));
  setNotice(tr('规则已保存，匹配该地址的会话现在可以免密进入。','Rule saved; matching clients can now enter without a password.'))
 }catch(e){setError(errorText(e instanceof Error?e.message:String(e),locale))}finally{setBusy(false)}}
 async function removeRule(id:string){setBusy(true);setError('');setNotice('');try{
  await api(`/admin/ip-rules/${id}`,{},'DELETE');
  setIpRules(await api<IpRules>('/admin/ip-rules'));
  setNotice(tr('规则已删除，其签发的免密会话已失效。','Rule removed; sessions it issued have been revoked.'))
 }catch(e){setError(errorText(e instanceof Error?e.message:String(e),locale))}finally{setBusy(false)}}
 async function operate(){
  if(!confirm||(confirm==='upgrade'&&!proxy.ready))return;
  setBusy(true);setError('');setNotice('');setConfirm(null);
  try{
   if(confirm==='upgrade'){
    const result=await api<{update:Update}>('/admin/upgrade',{source,...(prefix?{github_proxy_base_url:prefix}:{})});
    applyUpdate(result.update);
   }else{
    await api('/admin/restart',{});
    setNotice(tr('已请求重启，连接会短暂中断。','Restart requested. Connections will briefly disconnect.'));
   }
  }catch(e){setError(errorText(e instanceof Error?e.message:String(e),locale))}finally{setBusy(false)}
 }
 async function cancelUpgrade(){
  if(!update?.cancellable||!update.id||busy)return;
  setBusy(true);setError('');setNotice('');
  try{
   applyUpdate(await api<Update>('/admin/upgrade/cancel',{id:update.id}));
  }catch(e){
   const code=e instanceof Error?e.message:String(e);
   if(code==='upgrade_not_cancellable'){
    const current=await api<Update>('/admin/upgrade').catch(()=>null);
    if(current)applyUpdate(current);
   }
   setError(errorText(code,locale));
  }finally{setBusy(false)}
 }
 const stages:Record<string,[string,string]>={
  checking:['检查版本','Checking release'],downloading:['下载中','Downloading'],verifying:['校验中','Verifying'],
  backing_up:['备份中','Backing up'],restarting:['重启中','Restarting'],complete:['升级完成','Upgrade complete'],
  cancelling:['正在取消升级…','Cancelling upgrade…'],cancelled:['升级已取消，Hub 未重启。','Upgrade cancelled. Hub did not restart.'],
  failed:['升级失败，请查看日志','Upgrade failed. Check the logs.'],interrupted:['上次升级被中断','Previous upgrade interrupted']
 };
 return <Modal isOpen={open} onOpenChange={value=>{if(!value){setConfirm(null);onClose()}}} size="xl" className="admin-modal" overlayClassName="admin-overlay"><ModalHeader title={tr('控制台','Console')} closeLabel={tr('关闭','Close')}/><ModalBody>
  <nav className="flex gap-2 mb-4" aria-label={tr('后台导航','Administration navigation')}>{(['dashboard','system','access','logs'] as const).map(key=><Button key={key} className="flex-1 min-h-11" variant={tab===key?'secondary':'ghost'} aria-pressed={tab===key} onClick={()=>{setTab(key);setConfirm(null);fade.reset()}}>{key==='dashboard'?tr('统计概览','Dashboard'):key==='system'?tr('升级与重启','Updates & restart'):key==='access'?tr('IP 白名单','IP allowlist'):tr('系统日志','System logs')}</Button>)}</nav>
  {error&&<p role="alert" className="text-body-regular text-text-error-primary mb-4">{error}</p>}
  {notice&&<p role="status" className="text-body-regular text-text-secondary mb-4">{notice}</p>}
  {tab==='dashboard'&&stats&&<><div className="grid grid-cols-2 sm:grid-cols-3 gap-4">{[[tr('账号','Accounts'),stats.users],[tr('注册实例','Registered instances'),stats.instances],[tr('在线实例','Online instances'),stats.online],[tr('有效会话','Active sessions'),stats.sessions],[tr('离线实例','Offline instances'),stats.offline],[tr('运行时间（秒）','Uptime (seconds)'),stats.uptime_seconds]].map(([label,value])=><div key={label} className="rounded-3xl border border-border-button-default p-4"><p className="text-caption-1-regular text-text-secondary">{label}</p><p className="text-title-2-medium">{value}</p></div>)}</div><p className="text-caption-1-regular text-text-secondary mt-4 break-all" dir="ltr">v{stats.version} · {stats.revision}</p></>}
  {tab==='system'&&<div className="flex flex-col gap-4"><p className="text-body-regular">{tr('Hub 从 Xiechengqi/gotty-hub 的 GitHub Release 下载更新，校验 SHA256 并备份。替换程序前可取消升级，替换后 Hub 会自动重启。重启会断开终端连接，远端进程继续运行。','Hub downloads updates from Xiechengqi/gotty-hub GitHub Releases, verifies SHA256 and creates a backup. You can cancel until Hub replaces the binary. Hub then restarts automatically, disconnecting terminals while remote processes keep running.')}</p><p className="text-caption-1-regular break-all" dir="ltr">v{stats?.version} · {stats?.revision}</p>
  <details className="rounded-xl border border-border-button-default p-3 text-body-regular">
   <summary className="cursor-pointer">{tr('高级设置','Advanced settings')}</summary>
   <fieldset disabled={busy||update?.active||proxy.loading||proxy.saving} className="mt-3 flex flex-col gap-2 min-w-0">
    <label htmlFor="upgrade-source">GitHub Proxy</label>
    <select id="upgrade-source" className="rounded-lg border border-border-button-default bg-background-primary-default px-3 min-h-10" value={source}
      onChange={e=>{proxy.select(e.target.value as UpgradeSource);setConfirm(null);setRelease(null);setError('')}}>
     <option value="direct">{tr('不使用（直连）','None (direct)')}</option>
     <option value="sina">https://sina.dev</option>
     <option value="custom">{tr('自定义代理','Custom proxy')}</option>
    </select>
    {source==='custom'&&<>
     <label htmlFor="upgrade-prefix">{tr('HTTPS 代理前缀','HTTPS proxy prefix')}</label>
     <input id="upgrade-prefix" type="url" dir="ltr" autoComplete="off" spellCheck={false} placeholder="https://mirror.example.com/github"
      className="rounded-lg border border-border-button-default bg-background-primary-default px-3 min-h-10" value={custom}
      onBlur={proxy.flush} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}} onChange={e=>{proxy.edit(e.target.value);setConfirm(null);setRelease(null)}} aria-invalid={invalidProxy} aria-describedby="upgrade-prefix-help"/>
     <p id="upgrade-prefix-help" className="text-caption-1-regular text-text-secondary">{tr('仅用于下载程序。版本和校验值仍从 GitHub 或内置镜像获取。','Only the binary uses this proxy. Version and checksum come from GitHub or built-in mirrors.')}</p>
    </>}
   </fieldset>
   {!proxy.failed&&<p role="status" className="mt-2 text-caption-1-regular text-text-secondary">{proxy.loading?tr('正在加载…','Loading…'):proxy.saving?tr('正在保存…','Saving…'):proxy.ready?tr('设置已保存在此 Hub，所有管理员共用。','Settings are saved on this Hub for all administrators.'):tr('按回车或离开输入框即可保存。','Press Enter or leave the field to save.')}</p>}
  </details>
  {proxy.failed&&<div role="alert" className="text-body-regular text-text-error-primary">{tr('无法读取或保存升级设置，请检查 Hub 数据目录权限。','Could not load or save upgrade settings. Check Hub data directory permissions.')} <Button variant="secondary" onClick={proxy.retry}>{tr('重试','Retry')}</Button></div>}
  {invalidProxy&&<p role="alert" className="text-body-regular text-text-error-primary">{errorText('invalid_github_proxy',locale)}</p>}
  {release&&<p className="text-body-regular">{tr('最新版本','Latest release')}: {release.latest}</p>}
  {update?.stage&&<div className="flex flex-col gap-1">
   <div className="flex items-center justify-between gap-2">
    <p role="status" className="text-body-regular break-all">{stages[update.stage]?tr(...stages[update.stage]):update.stage}{update.stage==='downloading'&&update.source?tr(`（${update.source}）`,` via ${update.source}`):''}</p>
    {update.active&&update.cancellable&&update.id&&<Button variant="secondary" className="shrink-0" disabled={busy} onClick={cancelUpgrade}>{tr('取消','Cancel')}</Button>}
   </div>
   {update.active&&update.total>0&&<progress className="terminal-upload-progress" value={update.downloaded} max={update.total}/>}
   <p className="text-caption-1-regular text-text-secondary" dir="ltr">{update.target}{update.active&&update.downloaded?` · ${(update.downloaded/1048576).toFixed(1)} / ${(update.total/1048576).toFixed(1)} MiB`:''}</p>
  </div>}
  <div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={busy||update?.active||!proxy.ready} onClick={check}>{tr('检查更新','Check for updates')}</Button><Button variant="primary" disabled={busy||update?.active||!proxy.ready} onClick={()=>setConfirm('upgrade')}>{tr('升级系统','Upgrade Hub')}</Button><Button variant="secondary" disabled={busy||update?.active} onClick={()=>setConfirm('restart')}>{tr('重启系统','Restart Hub')}</Button></div>
  {confirm&&<div className="border border-border-button-default rounded-xl p-4 flex flex-col gap-4"><p className="text-body-regular">{tr(confirm==='restart'?'确认重启 Hub？':'确认下载最新 Release 并升级 Hub？',confirm==='restart'?'Restart Hub now?':'Download and install the latest Hub release?')}</p>{confirm==='upgrade'&&<p className="text-body-regular break-all">{tr('下载来源','Download source')} · <bdi>{downloadLabel}</bdi></p>}<div className="flex gap-2"><Button variant="danger" disabled={busy||update?.active||(confirm==='upgrade'&&!proxy.ready)} onClick={operate}>{tr('确认','Confirm')}</Button><Button variant="secondary" onClick={()=>setConfirm(null)}>{tr('取消','Cancel')}</Button></div></div>}
  </div>}
  {tab==='access'&&<div className="flex flex-col gap-4">
   <p className="text-body-regular text-text-secondary">{tr('名单内 IP 打开网页时免登录直接进入对应账号。规则按添加顺序匹配，重叠时先生效的规则优先；删除规则会立即使其签发的免密会话失效。','Clients from listed networks enter the matching account without a password. Rules match in insertion order and the earliest overlap wins; removing a rule revokes the sessions it issued immediately.')}</p>
   {ipRules?.client_ip&&<p className="text-caption-1-regular text-text-secondary" dir="ltr">{tr('当前连接地址','This connection')}: {ipRules.client_ip}{ipRules.match?tr(` → 可免密进入 ${ipRules.match}`,` → passwordless as ${ipRules.match}`):tr('（未匹配规则）',' (no rule matches)')}</p>}
   {!ipRules?.client_ip&&<p className="text-caption-1-regular text-text-secondary">{tr('当前连接的转发链不完整，无法解析客户端地址；免密登录在此链路上不可用。','The forwarding chain of this connection is incomplete, so no client address could be resolved; passwordless entry is unavailable on it.')}</p>}
   <div className="flex flex-col gap-2">
    {ipRules?.rules.map(rule=><div key={rule.id} className="flex items-center gap-2 rounded-xl border border-border-button-default p-3">
     <code className="flex-1 text-body-regular break-all" dir="ltr">{rule.cidr}</code>
     <span className="text-body-regular text-text-secondary">{rule.username}</span>
     <Button variant="ghost" className="quiet-button" disabled={busy} onClick={()=>removeRule(rule.id)}>{tr('删除','Remove')}</Button>
    </div>)}
    {ipRules&&ipRules.rules.length===0&&<p className="text-body-regular text-text-tertiary">{tr('暂无规则，所有访客都需要密码登录。','No rules yet; every visitor signs in with a password.')}</p>}
   </div>
   <div className="flex flex-col gap-2 rounded-xl border border-border-button-default p-4">
    <div className="flex flex-col sm:flex-row gap-2">
     <Input className="flex-1" inputDir="ltr" aria-label={tr('IP 或 CIDR','IP or CIDR')} placeholder={tr('IP 或 CIDR，如 192.168.1.0/24','IP or CIDR, e.g. 192.168.1.0/24')} value={ruleCidr} onChange={setRuleCidr}/>
     <Input className="sm:w-40" aria-label={tr('账号','Account')} placeholder={tr('账号','Account')} value={ruleUser} onChange={setRuleUser}/>
    </div>
    <div className="flex flex-wrap gap-2">
     <Button variant="primary" disabled={busy||!ruleCidr.trim()||!ruleUser.trim()} onClick={addRule}>{tr('添加规则','Add rule')}</Button>
     {ipRules?.client_ip&&<Button variant="secondary" disabled={busy} onClick={()=>setRuleCidr(ipRules.client_ip??'')}>{tr('填入当前 IP','Use current IP')}</Button>}
    </div>
   </div>
  </div>}
  {tab==='logs'&&<><p className="text-caption-1-regular text-text-secondary mb-2">{tr('最近 128 KiB，每 3 秒刷新；日志保留 7 天。','Latest 128 KiB, refreshed every 3 seconds; retained for 7 days.')}</p><div className="relative"><pre className="max-h-96 overflow-y-auto whitespace-pre-wrap break-all text-caption-1-regular bg-background-secondary-default rounded-xl p-4" dir="ltr" tabIndex={0} onScroll={fade.onScroll}>{logs||tr('暂无日志','No logs yet')}</pre><ScrollFade progress={fade.progress} surfaceClassName="from-background-secondary-default"/></div></>}
 </ModalBody></Modal>;
}
