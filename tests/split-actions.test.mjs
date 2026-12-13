import test from 'node:test';
import assert from 'node:assert/strict';
import { adminScript,normalizeAction } from '../lib/split-actions.mjs';
const domain={ action:'add',kind:'domain',value:'Demo.Example.com',target:'DIRECT' };
test('normalizes custom suffixes and exe names',()=>{
 assert.equal(normalizeAction(domain).rule,'DOMAIN-SUFFIX,demo.example.com,DIRECT');
 assert.equal(normalizeAction({...domain,action:'remove',kind:'process',value:'App.exe',target:'CPC'}).rule,'PROCESS-NAME,app.exe,CPC');
});
test('rejects commands, paths, unsupported options and protected services',()=>{
 for (const value of ['foo.com\n','*.com','a.co;exit','a.com,b','ts.net','localhost','a.ipify.org','127.0.0.1',"ab.cd'"]) assert.throws(()=>normalizeAction({...domain,value}));
 for (const value of ['../cmd.exe','tailscaled.exe','mihomo.exe','mstsc.exe','abc.exe\n']) assert.throws(()=>normalizeAction({...domain,kind:'process',value}));
 for (const req of [null,{action:'__proto__'},{action:'restore',path:'bad'},{...domain,target:'AUTO'}]) assert.throws(()=>normalizeAction(req));
});
test('all supported actions have local-session, locking and rollback guards',()=>{
 for (const input of [{action:'enable'},{action:'resume'},{action:'restore'},domain,{...domain,action:'remove'}]){
   const script=adminScript(input);
   assert.match(script,/Get-NetTCPConnection/);
   assert.match(script,/panel.lock/);
   assert.match(script,/exit 17/);
   assert.ok(Buffer.from(script,'utf16le').toString('base64').length<32000);
 }
});
test('pause only changes the pinned task and matching CPC exit, with no network dependency',()=>{
 const script=adminScript({action:'pause'});
 assert.throws(()=>normalizeAction({action:'pause',target:'DIRECT'}));
 const pause=script.slice(script.indexOf("if ($op -eq 'pause')"),script.indexOf('  CheckConflicts\n  $peer=@('));
 assert.match(pause,/TailscaleIPs -contains \$addr/);
 assert.match(pause,/if \(\$clearCpc\) \{ SetExit '' \}/);
 assert.match(pause,/CheckLocal[\s\S]*StopSplit[\s\S]*Disable-ScheduledTask[\s\S]*exit 0/);
 assert.doesNotMatch(pause,/\$curl|\.Online|https?:|CheckConflicts/);
 assert.doesNotMatch(script,/Stop-Process|taskkill|Unregister-ScheduledTask|Set-ItemProperty|netsh\.exe" winhttp set/i);
 assert.match(script,/Actions\[0\]\.Execute -ne \$core/);
});
test('enable and resume reject conflicting Windows settings and active tunnel adapters',()=>{
 for (const action of ['enable','resume']) {
   const script=adminScript({action});
   assert.match(script,/\$op -notin 'enable','resume'/);
   assert.match(script,/ProxyEnable -or \$settings.AutoConfigURL/);
   assert.match(script,/Get-NetAdapter \| Where-Object Status -eq 'Up'/);
   assert.match(script,/Where-Object Path -eq \$core/);
   assert.match(script,/CheckConflicts\s+if \(\(Get-FileHash/);
   assert.match(script,/Get-NetIPAddress -IPAddress \$domestic.IPAddressToString/);
 }
});
