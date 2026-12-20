const {assert,fs,hub,sleep,api,login}=require('./client.cjs');
const cancel='/admin/upgrade/cancel';

async function checkCancellation(owner,boot){
 const proxy=require('node:http').createServer();
 let target,disconnected=false;
 proxy.on('connect',(req,socket)=>{
  target=req.url;
  socket.on('error',()=>socket.destroy());
  socket.on('end',()=>socket.end());
  socket.on('close',()=>{disconnected=true});
  socket.resume(); // Never answer CONNECT or forward the request.
 });
 await new Promise(resolve=>proxy.listen(Number(process.env.HUB_TEST_PROXY_PORT),'127.0.0.1',resolve));
 try{
  const start=await api(owner,'/admin/upgrade',{source:'direct'});
  assert.equal(start.status,200);
  const {id,active,cancellable}=start.data.update;
  assert(id&&active&&cancellable);
  for(let i=0;i<100&&!target;i++)await sleep(20);
  assert.equal(target,'api.github.com:443');
  assert.equal((await api(owner,cancel,{id:'stale'})).status,409);
  assert.equal((await api(owner,'/admin/restart',{})).status,409);
  const stop=await api(owner,cancel,{id});
  assert.equal(stop.status,200);
  assert.equal(stop.data.cancellable,false);
  let state=stop.data;
  for(let i=0;i<100&&(state.active||!disconnected);i++){
   await sleep(20);
   state=(await api(owner,'/admin/upgrade')).data;
  }
  assert(disconnected,'the pending release request should be dropped');
  assert.equal(state.stage,'cancelled');
  assert.equal(state.active,false);
  assert.equal((await api(owner,'/me')).data.boot_id,boot);
 }finally{proxy.close()}
}
(async()=>{
 const owner=await login('admin');
 const me=await api(owner,'/me');assert.equal(me.data.is_admin,true);
 const other=await login('non-admin');assert.equal((await api(other,'/me')).data.is_admin,false);
 for(const path of ['/admin/dashboard','/admin/logs','/admin/version','/admin/upgrade'])assert.equal((await api(other,path)).status,403,path);
 for(const path of ['/admin/restart','/admin/upgrade'])assert.equal((await api(other,path,{})).status,403,path);
 assert.equal((await api(other,cancel,{id:'stale'})).status,403);
 assert.equal((await api({...owner,csrf:''},cancel,{id:'stale'})).status,403);
 const idle=await api(owner,cancel,{id:'stale'});
 assert.equal(idle.status,409);assert.equal(idle.data.error,'upgrade_not_cancellable');
 if(process.env.HUB_TEST_PROXY_PORT)await checkCancellation(owner,me.data.boot_id);
 const settings='/admin/upgrade-settings';
 const read=async()=>{const r=await api(owner,settings);assert.equal(r.status,200);return r.data;};
 assert.deepEqual(await read(),{source:'direct'});
 assert.equal((await api(other,settings)).status,403);
 assert.equal((await api(other,settings,{source:'sina'},'PUT')).status,403);
 assert.equal((await api(owner,settings,{source:'sina'},'PUT')).status,200);
 assert.deepEqual(await read(),{source:'sina'});
 assert.equal((await api(owner,settings,{source:'custom',github_proxy_base_url:'http://invalid.example'},'PUT')).status,400);
 assert.deepEqual(await read(),{source:'sina'});
 const custom={source:'custom',github_proxy_base_url:'https://mirror.example/gh'};
 assert.equal((await api(owner,settings,{...custom,github_proxy_base_url:custom.github_proxy_base_url+'///'},'PUT')).status,200);
 assert.deepEqual(await read(),custom);
 const invalid=await api(owner,'/admin/upgrade',{source:'custom',github_proxy_base_url:'http://invalid.example'});
 assert.equal(invalid.status,400);assert.equal(invalid.data.error,'invalid_github_proxy');
 assert.equal((await api(owner,'/admin/upgrade')).data.active,false);
 const stats=await api(owner,'/admin/dashboard');assert.equal(stats.status,200);assert(stats.data.users>=2&&stats.data.online===1);
 const logs=await api(owner,'/admin/logs');assert.equal(logs.status,200);assert(!logs.data.text.includes(process.env.HUB_PASSWORD));assert(logs.data.text.length<=140000);
 // Simulate an installed update: Linux /proc/self/exe now references a deleted inode.
 const binary=process.env.HUB_TEST_BINARY;fs.copyFileSync(binary,binary+'.new');fs.chmodSync(binary+'.new',0o755);fs.renameSync(binary+'.new',binary);
 assert.equal((await api(owner,'/admin/restart',{})).status,200);await sleep(4500);
 let ready=false;for(let i=0;i<150;i++){try{const r=await api(owner,'/admin/dashboard');if(r.status===200&&r.data.online===1&&r.data.uptime_seconds<15){ready=true;break}}catch{}await sleep(100)}assert(ready,'admin restart failed to recover service and device');
 assert.deepEqual(await read(),custom,'custom upgrade proxy survived restart');
 assert.equal((await api(owner,settings,{source:'direct'},'PUT')).status,200);
 assert.deepEqual(await read(),{source:'direct'});
 console.log('PASS upgrade cancellation and settings, admin role/denials, dashboard/log privacy and atomic binary replacement + actual exec/reconnect');
})().catch(e=>{console.error(e);process.exit(1)});
