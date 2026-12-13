import test from 'node:test';
import assert from 'node:assert/strict';
import { validSplit } from '../lib/split-status.mjs';

const state = {Peer:{one:{HostName:'CPC-example',TailscaleIPs:['100.64.0.2']}}};
const cfg = {mode:'rule',tun:{enable:true,'auto-route':true,'route-exclude-address':['100.64.0.0/10']},
  rules:['RULE-SET,china,DIRECT','MATCH,CPC'],proxies:[{name:'CPC',type:'http',server:'100.64.0.2',port:17969}]};
test('Mihomo config matches the actual Tailscale CPC',()=>{
  assert.equal(validSplit(cfg,state),true);
  assert.equal(validSplit(cfg,{Peer:{}}),false);
  assert.equal(validSplit({...cfg,proxies:[{...cfg.proxies[0],server:'100.64.0.3'}]},state),false);
});
test('Missing peer exclusions, disabled TUN or wrong fallback cannot claim split',()=>{
  for(const invalid of [null,{mode:'global'},{tun:{...cfg.tun,enable:false}},{tun:{...cfg.tun,'route-exclude-address':[]}},
    {rules:['MATCH,CPC']},{rules:['RULE-SET,china,DIRECT','MATCH,DIRECT']}]){
    assert.equal(validSplit(invalid?{...cfg,...invalid}:null,state),false);
  }
});
