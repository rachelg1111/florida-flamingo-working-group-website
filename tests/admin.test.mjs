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
    exports, Response, fetch, Deno: {env: {get: k => k === 'SUPABASE_URL' ? 'https://auth.example.org' : 'anon'}},
    require: module => {
      assert.equal(module, 'npm:@supabase/server');
      return {withSupabase: (config, callback) => {
        assert.equal(config.auth,'user');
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
