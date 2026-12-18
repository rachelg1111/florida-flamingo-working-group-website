// Exercise the Edge handlers without sending email or contacting a live project.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function handler(name, {fetch} = {}) {
  const path = new URL('../supabase/functions/' + name + '/index.ts', import.meta.url);
  const source = readFileSync(path, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}
  }).outputText;
  const exports = {};
  vm.runInNewContext(js, {
    exports, Response, fetch, File, URL, TextDecoder, TextEncoder, crypto, console:{error(){}}, Deno: {env: {get: k => k === 'SUPABASE_URL' ? 'https://auth.example.org' : 'anon'}},
    require: module => {
      assert.equal(module, 'npm:@supabase/server');
      return {withSupabase: (config, callback) => {
        assert.equal(config.auth,['submit-sighting','observer-followup'].includes(name)?'none':'user');
        return callback;
      }};
    }
  });
  return exports.default.fetch;
}

const member = {email: 'reviewer@example.org', role: 'reviewer', active: true};
function context(rpc, email = member.email) {
  return {
    userClaims: {email},
    supabaseAdmin: {
      rpc,
      from(name) {
        assert.equal(name, 'admin_allowlist');
        const filters = {};
        return {
          select() { return this; },
          eq(key, value) { filters[key] = value; return this; },
          async maybeSingle() {
            if (filters.email === member.email) return {data: member};
            if (filters.email === 'inactive@example.org' && !filters.active) return {data: {email: filters.email}};
            return {data: null};
          }
        };
      }
    }
  };
}
function post(body) {
  return new Request('https://admin.example.org', {
    method: 'POST', body: JSON.stringify(body),
    headers: {authorization: 'Bearer example', 'content-type': 'application/json'}
  });
}

test('only active members can stamp views and the client cannot impersonate the verifier', async () => {
  const api = handler('admin-sighting-editor');
  const calls = [];
  const rpc = async (name, params) => {
    calls.push({name, params});
    return {data:{status:'verified', activity:{verified_by:member.email}}};
  };
  const open = {action:'viewSighting', id:'a', email:'other@example.org', status:'archived'};
  assert.equal((await api(post(open), context(rpc,'inactive@example.org'))).status,403);
  assert.equal((await api(post({...open,action:'updateStatus',status:'bad'}),context(rpc))).status,400);
  assert.equal(calls.length,0);
  const viewed = await api(post(open),context(rpc));
  assert.equal(viewed.status,200);
  assert.equal(calls[0].params.p_action,'view');
  assert.equal(calls[0].params.p_actor,member.email);
  assert.equal(calls[0].params.p_status,null);
  const marked = await api(post({...open,action:'updateStatus',status:'verified'}),context(rpc));
  assert.equal((await marked.json()).activity.verified_by,member.email);
  assert.equal(calls[1].name,'ffwg_review_sighting');
  assert.equal(calls[1].params.p_actor,member.email);
  assert.equal(calls[1].params.p_action,'status');
  assert.equal((await api(post(open),context(async()=>({data:null})))).status,404);
});

test('the legacy combined status and notes endpoint uses the same atomic review action', async () => {
  let args;
  const api = handler('admin-api');
  const res = await api(post({action:'updateSighting',id:'a',status:'verified',internal_notes:'Checked'}),
    context(async (name, params) => { args = {name, ...params}; return {data:{status:'verified'}}; }));
  assert.equal(res.status,200);
  assert.deepEqual(args,{name:'ffwg_review_sighting',p_id:'a',p_actor:member.email,p_action:'status_and_notes',p_status:'verified',p_notes:'Checked'});
});

test('email changes use the current user token, keep role server-side and reserve existing addresses', async () => {
  const requests = [];
  const api = handler('admin-api',{fetch:async (url,opts) => {
    requests.push({url,opts});
    return Response.json({email:member.email,new_email:'new@example.org'});
  }});
  const request = email => post({action:'requestEmailChange',email,role:'owner',email_confirm:true});
  for(const email of [member.email,'broken','inactive@example.org']){
    assert.ok((await api(request(email),context())).status >= 400);
  }
  assert.equal((await api(request('new@example.org'),context(null,'stranger@example.org'))).status,403);
  assert.equal(requests.length,0);
  const res = await api(request(' NEW@EXAMPLE.ORG '),context());
  assert.deepEqual(await res.json(),{ok:true,confirmed:false});
  assert.equal(requests.length,1);
  const {url,opts} = requests[0];
  assert.equal(new URL(url).pathname,'/auth/v1/user');
  assert.equal(new URL(url).searchParams.get('redirect_to'),'https://floridaflamingowg.org/admin');
  assert.equal(opts.method,'PUT');
  assert.equal(opts.headers.Authorization,'Bearer example');
  assert.equal(opts.headers.apikey,'anon');
  assert.deepEqual(JSON.parse(opts.body),{email:'new@example.org'});
});

function actor(role, subject, rpc) {
  const email=role+'@example.org';
  const ctx=context(undefined,email);
  ctx.userClaims.sub=subject;
  ctx.supabase={rpc};
  ctx.supabaseAdmin.from=table=>{
    assert.equal(table,'admin_allowlist');
    return {
      select(){return this;},eq(){return this;},
      async maybeSingle(){return {data:{email,role,active:true,owner_user_id:role==='owner'?'pinned':null}};}
    };
  };
  return ctx;
}

test('only the bound owner can add, promote, reactivate or inspect accounts',async()=>{
  const api=handler('admin-api');
  const grants=[];
  const rpc=async (fn,args)=>{grants.push({fn,...args});return {data:{ok:true}};};
  const input={email:' TEST@example.org ',role:'admin',active:true,owner_user_id:'pinned',actor:'owner@example.org'};
  for(const role of ['reviewer','admin','owner']){
    for(const action of ['addAdmin','updateAdmin','listAdmins']){
      assert.equal((await api(post({...input,action}),actor(role,'someone-else',rpc))).status,403);
    }
  }
  assert.equal(grants.length,0);
  const owner=actor('owner','pinned',rpc);
  for(const fields of [{role:'owner'},{email:'owner@example.org'},{email:'bad'},{email:'a@b.org,c@d.org'}]){
    assert.equal((await api(post({...input,...fields,action:'addAdmin'}),owner)).status,400);
  }
  assert.equal(grants.length,0);
  for(const action of ['addAdmin','updateAdmin']){
    assert.equal((await api(post({...input,action}),owner)).status,200);
  }
  assert.deepEqual(grants,[true,false].map(p_create=>({fn:'ffwg_manage_access',p_email:'test@example.org',p_role:'admin',p_active:true,p_create})));
  owner.supabase.rpc=async()=>({error:{code:'23505'}});
  assert.equal((await api(post({...input,action:'addAdmin'}),owner)).status,409);
  owner.supabase.rpc=async()=>({error:{code:'42501'}});
  assert.equal((await api(post({...input,action:'updateAdmin'}),owner)).status,403);
});

test('sample previews are owner-only and never queue a message or stamp a view',async()=>{
  const api=handler('admin-api');
  const body={action:'previewObserverMail',event:'verified',message:'Thanks!',internal_notes:'private'};
  const calls=[];
  const rpc=async(name,params)=>{calls.push({name,...params});return {data:{enabled:false}};};
  assert.equal((await api(post(body),context(rpc))).status,403);
  assert.equal((await api(post({...body, id:'test'}),context(rpc))).status,200);
  assert.equal(calls.pop().p_id,'test');
  const owner=actor('owner','pinned');
  owner.supabaseAdmin.rpc=rpc;
  assert.equal((await api(post({...body,event:'archived'}),owner)).status,400);
  assert.equal((await api(post(body),owner)).status,200);
  assert.deepEqual(calls,[{name:'ffwg_preview_observer_mail',p_event:'verified',p_message:'Thanks!',p_id:null}]);
});

test('reviewers can write a personal message separately from private notes on both review paths',async()=>{
  const calls=[];
  for(const [file,action] of [['admin-api','updateSighting'],['admin-sighting-editor','updateStatus']]){
    const api=handler(file);
    const body={id:'test',action,status:'needs_info',internal_notes:'Private',observer_message:'A clearer photo would help.'};
    const admin=actor('reviewer','ordinary');
    admin.supabaseAdmin.rpc=async(name,params)=>{calls.push({name,...params});return {data:{status:'needs_info'}};};
    assert.equal((await api(post({...body,observer_message:'a'.repeat(801)}),admin)).status,400);
    assert.equal((await api(post(body),admin)).status,200);
    assert.equal(calls.at(-1).p_message,body.observer_message);
    assert.equal(calls.at(-1).p_actor,'reviewer@example.org');
    assert.equal(calls.at(-1).p_notes,file==='admin-api'?body.internal_notes:undefined);
  }
});

test('only complete reports notify the team, even without email, after photo metadata',async()=>{
  const api=handler('submit-sighting');
  for(const mode of ['no-email','photo-error','ok','queue-error']){
    const steps=[];
    const form=new FormData();
    for(const [key,value] of Object.entries({kind:'sighting',name:'Observer',location:'Lagoon',date:'2025-01-31',count:'1',bands:'no',consent:'on'}))form.set(key,value);
    if(mode!=='no-email')form.set('email','observer@example.org');
    form.set('photos',new File([new Uint8Array([255,216,255,0])],'photo.jpg',{type:'image/jpeg'}));
    const db={
      from:table=>({
        insert(){steps.push(table);return this;},select(){return this;},
        single:async()=>({data:{id:'id',reference_no:11,submitted_at:'2025-12-31T23:59:00Z'}}),
        delete(){steps.push('delete');return this;},eq(){return this;}
      }),
      storage:{from:()=>({upload:async()=>({error:mode==='photo-error'})})},
      async rpc(name,params){steps.push([name,params.p_id]);if(mode==='queue-error')throw Error('offline');return {};}
    };
    const req=new Request('https://example.org',{method:'POST',body:form,headers:{origin:'https://floridaflamingowg.org'}});
    const response=await api(req,{supabaseAdmin:db});
    if(mode==='photo-error'){
      assert.equal(response.status,502);assert.deepEqual(steps,['sightings','delete']);
    }else{
      assert.equal(response.status,200);
      assert.equal((await response.json()).reference,'FFWG-2025-00011');
      assert.deepEqual(steps,['sightings','sighting_photos',['ffwg_complete_sighting','id'],...(mode==='queue-error'?[['ffwg_complete_sighting','id']]:[])]);
    }
  }
});

test('reviewers can edit the record and add photos but never delete or run an import',async()=>{
  const admin=handler('admin-api'),edit=handler('admin-sighting-editor');
  const ctx=actor('reviewer','member');
  for(const action of ['deleteSighting','commitImport','rollbackImport','validateImport','listImports','addAdmin','updateAdmin']){
    assert.equal((await admin(post({action,id:'id',role:'owner'}),ctx)).status,403);
  }
  assert.equal((await edit(post({action:'deletePhoto',id:'id',photo_id:'photo'}),ctx)).status,403);
  assert.equal((await edit(post({action:'addPhotos',id:'id'}),ctx)).status,400);
  const prev=ctx.supabaseAdmin.from;
  const writes={};
  ctx.supabaseAdmin.from=table=>table==='admin_allowlist'?prev(table):{
    update(values){writes[table]=values;return this;},
    select(){return this;},eq(){return this;},insert(){return {};},
    order(){return this;},limit(){return {data:[]};},maybeSingle:async()=>({data:{id:'id'}})
  };
  assert.equal((await edit(post({action:'updateSighting',id:'id',location_description:'Lagoon',sighting_date:'2026-01-01',flamingo_count:4}),ctx)).status,200);
  assert.equal(writes.sightings.flamingo_count,4);
  assert.equal((await admin(post({action:'listContactInquiries'}),ctx)).status,200);
  const id=crypto.randomUUID();
  ctx.supabaseAdmin.rpc=async (name,args)=>{writes.activity={name,...args};return {data:{id,status:args.p_status}};};
  assert.equal((await admin(post({action:'updateContactInquiry',id,status:'reviewing'}),ctx)).status,200);
  assert.equal(writes.activity.name,'ffwg_review_inquiry');
  assert.equal(writes.activity.p_actor,'reviewer@example.org');
  assert.equal(writes.activity.p_status,'reviewing');
  assert.equal(writes.activity.p_action,'save');
});

test('inquiry summaries load stamps without opening messages or fetching notes',async()=>{
  const admin=handler('admin-api');
  const ctx=actor('admin','member');
  const id=crypto.randomUUID();
  const prev=ctx.supabaseAdmin.from;
  const calls=[];
  ctx.supabaseAdmin.from=name=>name==='admin_allowlist'?prev(name):{
    select(columns){assert.equal(name,'contact_inquiries');assert.equal(columns,'id,reference_no,submitted_at,name,topic,status');return this;},
    order(){return this;},limit(){return {data:[{id,topic:'General inquiry'}]};}
  };
  ctx.supabaseAdmin.rpc=async(name,args)=>{
    calls.push([name,...args.p_ids]);
    return {data:[{inquiry_id:id,viewers:[],revision:'0'}]};
  };
  const result=await admin(post({action:'listContactInquiries',summaryOnly:true}),ctx);
  assert.deepEqual((await result.json()).rows[0].activity,{inquiry_id:id,viewers:[],revision:'0'});
  assert.deepEqual(calls,[['ffwg_inquiry_activity',id]]);
});

test('inquiry views are explicit, use only the signed-in actor and cannot send or change status',async()=>{
  const api=handler('admin-api'),id=crypto.randomUUID(),calls=[];
  const request={action:'viewContactInquiry',id,status:'responded',internal_notes:'edit',p_actor:'other@example.org'};
  const rpc=async(name,args)=>{calls.push({name,...args});return {data:{id,activity:{viewers:[]}}};};
  for(const email of ['inactive@example.org','outsider@example.org']){
    assert.equal((await api(post(request),context(rpc,email))).status,403);
  }
  assert.equal((await api(post({...request,id:'bad'}),context(rpc))).status,400);
  assert.equal((await api(post(request),context(rpc))).status,200);
  assert.deepEqual(calls,[{name:'ffwg_review_inquiry',p_actor:member.email,p_id:id,p_action:'view',p_notes:null,p_status:null,p_revision:null}]);
  assert.equal((await api(post(request),context(async()=>({data:null})))).status,404);
});

test('inquiry status and note edits pass the original revision to prevent stale overwrites',async()=>{
  const api=handler('admin-api'),id=crypto.randomUUID(),calls=[];
  const request={action:'updateContactInquiry',id,status:'responded',revision:'15',email:'other@example.org',internal_notes:'staff only'};
  const rpc=async(name,args)=>{calls.push({name,...args});return {data:{conflict:true}};};
  for(const bad of [{status:'verified'},{internal_notes:'X'.repeat(10001)}]){
    assert.equal((await api(post({...request,...bad}),context(rpc))).status,400);
  }
  assert.equal((await api(post(request),context(rpc))).status,409);
  assert.deepEqual(calls,[{name:'ffwg_review_inquiry',p_actor:member.email,p_id:id,p_action:'save',p_notes:'staff only',p_status:'responded',p_revision:'15'}]);
});

test('inbox reads use the verified user identity and reject invalid alert IDs',async()=>{
  const api=handler('admin-api');
  const ctx=actor('reviewer','signed-in');
  const calls=[];
  ctx.supabaseAdmin.rpc=async(name,params)=>{calls.push({name,...params});return {data:{rows:[],unread:0}};};
  const read=crypto.randomUUID();
  const payload={action:'teamInbox',read,p_actor:'owner@example.org',p_user:'forged'};
  assert.equal((await api(post({...payload,read:'bad'}),ctx)).status,400);
  assert.equal((await api(post(payload),ctx)).status,200);
  assert.deepEqual(calls,[{name:'ffwg_team_inbox',p_user:'signed-in',p_actor:'reviewer@example.org',p_read:read,p_find:null}]);
});

test('private links never authorize choosing a sighting or exposing a report',async()=>{
  const api=handler('observer-followup');
  for(const mode of ['bad-token','closed','check','empty','ok','empty-photo','replay','error']){
    const calls=[];
    const form=new FormData();
    const request=crypto.randomUUID();
    form.set('token',mode==='bad-token'?'invalid':'a'.repeat(64));form.set('request',request);
    form.set('sighting_id','spoofed');form.set('observer_email','wrong@example.org');
    if(mode==='check')form.set('mode','check');
    if(mode!=='empty')form.set('message','Here is another detail.');
    if(mode==='empty-photo')form.set('photos',new File(['wrong'],'x.jpg',{type:'image/jpeg'}));
    if(mode==='ok')form.set('photos',new File([new Uint8Array([255,216,255,0])],'real.jpg',{type:'image/jpeg'}));
    const db={
      storage:{from:()=>({upload:async()=>({})})},
      async rpc(name,params){
        calls.push({name,...params});
        if(name==='ffwg_followup_status')return {data:mode==='closed'?'closed':mode==='replay'?'saved':'ready'};
        return mode==='error'?{error:{code:'internal'}}:{data:'created'};
      }
    };
    const req=new Request('https://example.org',{method:'POST',body:form,headers:{origin:'https://floridaflamingowg.org'}});
    const res=await api(req,{supabaseAdmin:db});
    assert.equal(res.status,{'bad-token':410,closed:410,check:200,empty:400,ok:200,'empty-photo':400,replay:200,error:502}[mode]);
    assert.equal(calls.filter(c=>c.name==='ffwg_save_followup').length,['ok','error'].includes(mode)?1:0);
    assert.ok(!JSON.stringify(calls).includes('spoofed')&&!JSON.stringify(calls).includes('a'.repeat(64)));
    if(mode==='ok'){
      assert.ok(calls[1].p_photos[0].storage_path.startsWith('followups/'+request+'/'));
      assert.deepEqual(await res.json(),{ok:true});
    }
  }
});
