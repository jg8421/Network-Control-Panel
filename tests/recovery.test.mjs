import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {monitor,fault} from '../lib/recovery.mjs';
import {adminScript} from '../lib/split-actions.mjs';

test('only repair the configured online CPC and an active split task',()=>{
  const addr='100.64.0.9';
  const peer={HostName:'CPC-test',Online:true,TailscaleIPs:[addr]};
  const state={BackendState:'Running',Peer:{one:peer}};
  const local={running:true,cpcAddress:addr,adapterUp:false};
  assert.equal(fault(state,true,local),'');
  assert.equal(fault(state,false,local),'adapter');
  state.ExitNodeStatus={TailscaleIPs:[addr]};
  local.conflict=true;
  assert.equal(fault(state,true,local),'conflict');
  for(const change of [{running:false},{task:'任务已禁用'},{cpcAddress:null},{cpcAddress:'100.64.0.2'}])
    assert.equal(fault(state,true,{...local,...change}),'');
  peer.Online=false;
  assert.equal(fault(state,true,local),'');
  peer.Online=true;
  state.ExitNodeStatus.TailscaleIPs=['100.64.0.7'];
  assert.equal(fault(state,false,local),'');
});
test('a transient or changing fault breaks the streak and failed repairs cool down',async()=>{
  let time=0,attempts=0,reason='adapter';
  const tick=monitor(()=>reason,()=>{attempts++;throw Error('offline')},()=>time);
  await tick();reason='';await tick();reason='adapter';await tick();
  reason='conflict';await tick();assert.equal(attempts,0);
  await Promise.all([tick(),tick()]);assert.equal(attempts,1);
  time=599999;await tick();await tick();assert.equal(attempts,1);
  time++;await tick();await tick();assert.equal(attempts,2);
});
test('upgrade carries the guard and leaves the existing scheduler alone',()=>{
  const read=p=>readFileSync(p,'utf8');
  const upgrade=read('scripts/Upgrade-Panel.ps1');
  const version=JSON.parse(read('package.json')).version;
  assert.ok(upgrade.includes("$next -ne '"+version+"'"));
  assert.match(upgrade,/lib\\recovery\.mjs/);
  assert.match(upgrade,/scripts\\Install-CpcSplit\.ps1/);
  assert.doesNotMatch(upgrade,/(?:Set|Register|Disable|Unregister)-ScheduledTask/i);
  assert.match(read('server.mjs'),/startGuard\(splitStatus/);
  const setup=read('scripts/Install-CpcSplit.ps1');
  assert.match(setup,/PT45S/);
  assert.match(setup,/MultipleInstances IgnoreNew/);
  assert.match(setup,/RepetitionInterval \(New-TimeSpan -Minutes 1\)/);
  assert.match(setup,/-Trigger @\(\$boot,\$retry\)/);
  const repair=adminScript({action:'resume'},true);
  assert.match(repair,/\$autoRepair=\$true/);
  assert.match(repair,/!\$t.Settings.Enabled/);
  assert.match(repair,/ExitNodeStatus.TailscaleIPs -notcontains \$addr/);
  assert.match(adminScript({action:'resume'}),/\$autoRepair=\$false/);
});
