import {networkInterfaces} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
const run=promisify(execFile);
export function fault(state,meta,local){
  if (state?.BackendState!=='Running'||!local?.running||local.task==='任务已禁用') return '';
  const addr=local.cpcAddress;
  if(!addr)return '';
  if (!Object.values(state.Peer||{}).some(p=>p.Online && /^cpc-/i.test(p.HostName)&&p.TailscaleIPs?.includes(addr))) return '';
  if(state.ExitNodeStatus) return state.ExitNodeStatus.TailscaleIPs?.includes(addr)&&local.conflict?'conflict':'';
  return !meta && local.adapterUp===false?'adapter':'';
}
export function monitor(read,repair,now=Date.now){
  let last='',busy=false,until=0;
  return async ()=>{
    if(busy||now()<until)return;
    busy=true;
    try{
      const reason=await read();
      if(!reason||reason!==last){last=reason;return}
      last='';until=now()+600000;
      await repair();
    }catch{last='';/* Failed probes break the streak. */}finally{busy=false}
  };
}
export function startGuard(snapshot,repair,locked){
  const check=monitor(async()=>{
    if(locked())return '';
    const meta=!!networkInterfaces().Meta?.some(a=>a.family==='IPv4');
    const {stdout}=await run(join(process.env.ProgramFiles,'Tailscale','tailscale.exe'),['status','--json'],{windowsHide:true,timeout:5000,maxBuffer:2097152});
    const state=JSON.parse(stdout);
    if(meta&&!state.ExitNodeStatus)return '';
    return fault(state,meta,await snapshot(false,true));
  },async()=>{if(!locked())await repair()});
  setInterval(check,45000).unref();
}
