// IP allowlist passwordless entry: rule management, auto-login, session
// binding, sign-out suppression, revocation and forwarding-chain handling.
// The Hub trusts loopback proxies by default, so the test drives client
// addresses through X-Forwarded-For exactly as a reverse proxy would.
const {assert,hub,login,api}=require('./client.cjs');

const post=(path,body,headers={})=>fetch(hub+'/api/v1'+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
const xff=ip=>({'x-forwarded-for':ip});
const apiXff=async(s,ip,path,body,method)=>{
 const r=await fetch(hub+'/api/v1'+path,{method:method??(body===undefined?'GET':'POST'),headers:{cookie:s.cookie,'content-type':'application/json','x-csrf-token':s.csrf,'x-forwarded-for':ip},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await r.json().catch(()=>({}));return {status:r.status,data};
};
const enter=async(manual,ip,headers={})=>{
 const response=await post('/auth/auto-login',{manual},{...xff(ip),...headers});
 if(response.status!==200)return {status:response.status};
 const account=await response.json();
 return {status:200,account,cookie:response.headers.get('set-cookie').split(';')[0],csrf:account.csrf};
};

(async()=>{
 // No rules yet: nothing is available, whatever the network.
 assert.equal((await post('/auth/auto-login',{manual:false})).status,403);
 assert.equal((await post('/auth/auto-login',{manual:false},xff('127.0.0.1'))).status,403);

 // Rule management is admin-only.
 const owner=await login('ipuser');
 assert.equal((await api(owner,'/admin/ip-rules')).status,403);
 assert.equal((await api(owner,'/admin/ip-rules',{cidr:'127.0.0.1',username:'ipuser'})).status,403);
 const admin=await login('admin');

 // Validation: bad networks and unknown accounts are rejected.
 assert.equal((await api(admin,'/admin/ip-rules',{cidr:'not-an-ip',username:'ipuser'})).status,400);
 const badUser=await api(admin,'/admin/ip-rules',{cidr:'127.0.0.1',username:'nobody'});
 assert.equal(badUser.status,400);
 assert.equal(badUser.data.error,'unknown_username');

 // A direct trusted-loopback connection without forwarding headers resolves
 // no client address and stays excluded even when a rule would cover it.
 assert.equal((await api(admin,'/admin/ip-rules',{cidr:'127.0.0.1',username:'ipuser'})).status,200);
 assert.equal((await post('/auth/auto-login',{manual:false})).status,403);
 const listing=await api(admin,'/admin/ip-rules');
 assert.equal(listing.data.rules.length,1);
 assert.equal(listing.data.match,null,'unresolvable chain never matches');
 assert.equal((await post('/auth/auto-login',{manual:false},xff('garbage'))).status,403,'malformed chains fail closed');

 // The proxy chain selects the first untrusted hop; forged left entries die.
 assert.equal((await post('/auth/auto-login',{manual:false},xff('127.0.0.1, 203.0.113.9'))).status,403,'left of an untrusted hop is client-controlled');

 // Passwordless entry issues a working session for the rule's account.
 const first=await enter(false,'127.0.0.1');
 assert.equal(first.status,200);
 assert.equal(first.account.username,'ipuser');
 const me=await apiXff(first,'127.0.0.1','/me');
 assert.equal(me.status,200);
 assert.equal(me.data.username,'ipuser');

 // Sessions are bound to the exact address they were issued to.
 const unresolvable=await fetch(hub+'/api/v1/me',{headers:{cookie:first.cookie}});
 assert.equal(unresolvable.status,401,'no resolvable address: bound session fails closed');
 const moved=await fetch(hub+'/api/v1/me',{headers:{cookie:first.cookie,...xff('192.0.2.77')}});
 assert.equal(moved.status,401,'a different network cannot reuse the cookie');
 const sameNetwork=await fetch(hub+'/api/v1/me',{headers:{cookie:first.cookie,...xff('127.0.0.1')}});
 assert.equal(sameNetwork.status,200,'the issuing network keeps the session');

 // Logout emits the signed-out marker, and only that marker suppresses
 // silent re-entry; a manual confirmation always overrides it.
 const signout=await fetch(hub+'/api/v1/auth/logout',{method:'POST',headers:{cookie:first.cookie,'content-type':'application/json','x-csrf-token':first.csrf,...xff('127.0.0.1')},body:'{}'});
 assert.equal(signout.status,200);
 assert.match(signout.headers.get('set-cookie')??'',/hub_session=signed-out/);
 const suppressed={'x-forwarded-for':'127.0.0.1',cookie:'hub_session=signed-out'};
 assert.equal((await post('/auth/auto-login',{manual:false},suppressed)).status,409);
 assert.equal((await post('/auth/auto-login',{manual:true},suppressed)).status,200,'manual entry overrides suppression');
 assert.equal((await enter(false,'127.0.0.1')).status,200,'without the marker nothing suppresses re-entry');

 // Removing the rule revokes every session it issued, immediately.
 const bound=await enter(true,'127.0.0.1');
 assert.equal(bound.status,200);
 const rules=(await api(admin,'/admin/ip-rules')).data.rules;
 assert.equal((await api(admin,`/admin/ip-rules/${rules[0].id}`,{},'DELETE')).status,200);
 const revoked=await fetch(hub+'/api/v1/me',{headers:{cookie:bound.cookie,...xff('127.0.0.1')}});
 assert.equal(revoked.status,401,'revocation is immediate');
 assert.equal((await enter(true,'127.0.0.1')).status,403);

 // CIDR rules match whole networks.
 assert.equal((await api(admin,'/admin/ip-rules',{cidr:'198.51.100.0/24',username:'ipuser'})).status,200);
 const cidr=await enter(false,'198.51.100.77');
 assert.equal(cidr.status,200);
 assert.equal(cidr.account.username,'ipuser');

 // Leave the hub clean for the suites that share it.
 for(const rule of (await api(admin,'/admin/ip-rules')).data.rules){
  assert.equal((await api(admin,`/admin/ip-rules/${rule.id}`,{},'DELETE')).status,200);
 }
 console.log('PASS IP allowlist validation, admin isolation, fail-closed chains, passwordless entry, session binding, sign-out suppression, immediate revocation and CIDR matching');
})().catch(e=>{console.error(e);process.exit(1)});
