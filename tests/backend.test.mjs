import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';

test('panel only imports split and Windows helpers and has no third-party controls',async()=>{
  for(const f of ['server.mjs','lib/windows.mjs','lib/recovery.mjs','lib/split-actions.mjs','lib/split-status.mjs','public/app.js']){
    const s=await fs.readFile(f,'utf8');
    assert.doesNotMatch(s,/saturn|土星|tidalab|settings\.json|tx0cdn|sysproxy|controllerUrl|readSaturnQuota|startDirectGuard|startAutoRoute/i);
  }
});
test('old routes removed, local-only CSRF and origin checks retained',async t=>{
  const srv=createServer().listen(0,'127.0.0.1');
  await once(srv,'listening');
  const port=srv.address().port;
  srv.close();await once(srv,'close');
  const child=spawn(process.execPath,['--import','data:text/javascript,process.env.ProgramFiles%3Dprocess.cwd()','server.mjs','--port',String(port)],{windowsHide:true});
  t.after(()=>child.kill());
  await once(child.stdout,'data');
  const url='http://127.0.0.1:'+port;
  const status=await (await fetch(url+'/api/status')).json();
  assert.equal(status.routeMode.mode,'absent');
  assert.equal(status.settings,undefined);
  const headers={'X-Panel-Request':'1','X-CSRF-Token':status.csrfToken};
  const post=(name,h)=>fetch(url+'/api/'+name,{method:'POST',headers:h,body:'{}'});
  for(const name of ['engine/start','system-proxy','network-mode','settings','route','select','test','automatic-chatgpt','ordinary-direct']){
    assert.equal((await post(name,headers)).status,404);
  }
  assert.equal((await post('split-action',{})).status,403);
  assert.equal((await post('split-action',{...headers,Origin:'https://example.com'})).status,403);
  assert.equal((await post('refresh',headers)).status,200);
});
