'use strict';

const $ = (id) => document.getElementById(id);
const app = { status: null, loading: false, csrf: '', testResults: new Map(), testing: new Set(), testingAll: false, action: false, reconnecting: false, traffic: { up: [], down: [] }, toastTimer: null };
const setText = (id, value) => { $(id).textContent = value == null ? '—' : String(value); };
const show = (id, visible) => $(id).classList.toggle('hidden', !visible);
function element(tag, className, text) { const el = document.createElement(tag); if (className) el.className = className; if (text != null) el.textContent = String(text); return el; }
function toast(message, error = false) { clearTimeout(app.toastTimer); const el = $('toast'); el.textContent = message; el.className = 'toast' + (error ? ' error' : ''); app.toastTimer = setTimeout(() => el.classList.add('hidden'), error ? 6500 : 4200); }
async function api(path, body) {
  const options = { credentials: 'same-origin', headers: { 'Accept': 'application/json' } };
  if (body !== undefined) { options.method = 'POST'; options.headers['Content-Type'] = 'application/json'; options.headers['X-Panel-Request'] = '1'; if (app.csrf) options.headers['X-CSRF-Token'] = app.csrf; options.body = JSON.stringify(body); }
  const response = await fetch(path, options);
  let result; try { result = await response.json(); } catch { throw new Error('控制台暂时没有响应，请稍后刷新。'); }
  if (!response.ok || result.ok === false) throw new Error(typeof result.error === 'string' ? result.error : result.error?.message || result.message || '操作未完成，请稍后重试。');
  return result;
}

async function refresh() {
  if(app.loading || app.action) return;
  app.loading = true;
  try {
    const data = await api('/api/status');
    app.csrf=data.csrfToken;
    app.status=data;
    setText('version','版本 '+data.version);
    renderSplit(data);
  } catch(e) {
    setText('controller-label','控制台未连接');
    setText('region-status',e.message);
    show('split',false);
  } finally {app.loading=false;}
}
$('refresh').addEventListener('click',refresh);
async function action(url,input) {
  if(app.action) return;
  app.action=true;
  renderSplit(app.status);
  try {const result=await api(url,input);toast(result.message);}
  catch(e) {toast(e.message,true);}
  finally {app.action=false;await refresh();}
}
function drawPeers(peers) {
  const rows = (peers || []).map(p => {
    const row = element('div', 'split-row peer');
    row.append(element('strong', '', p.name), element('span', '', [p.path,p.latency].filter(Boolean).join(' · ')));
    return row;
  });
  $('peer-list').replaceChildren(...(rows.length ? rows : [element('p','','暂未获取设备状态')]));
}
function renderSplit(status) {
  const s = status.split;
  show('split',s.installed);
  if (!s.installed) {setText('region-status','未安装智能分流');setText('controller-label','未安装');return;}
  const ok = s.active && !s.conflict;
  setText('cn-caption',ok?'本地运营商 · 直连':'以实测出口为准');
  const title = s.conflict ? '智能分流 · 线路冲突' : ok ? '智能分流运行中' :
    s.paused ? '智能分流已暂停' : s.global ? '全局出口运行中' : '智能分流待检查';
  setText('split-title',title);
  setText('controller-label',ok ? 'Mihomo 运行中' : s.paused ? '已暂停' : '检查线路');
  $('controller-pill').className = 'status-pill ' + (ok ? 'connected' : 'offline');
  setText('region-status',ok ? '国内直连 · 海外及其余 TCP 流量经新加坡 CPC' : s.paused ? '可手动连接其他客户端，恢复前请先断开。' : '请核对当前出口与后台任务');
  setText('direct-routing-status',ok ? '国内直连规则已加载' : s.paused ? '已暂停' : '分流状态待确认');
  setText('split-task',[s.task, s.issue, s.conflict ? '检测到其他代理、出口或设备状态异常，请先排查。' : ''].filter(Boolean).join(' · '));
  show('split-pause',!s.paused);
  show('split-on',!s.running && !s.conflict); show('split-off',ok);
  for (const id of ['split-on','split-off','split-pause','rule-add']) $(id).disabled = app.action || (id === 'rule-add' && !ok);
  drawPeers(s.peers);
  setText('rule-count',(s.rules || []).length + ' 条规则');
  setText('rules',(s.rules || []).join('\n'));
  $('rule-custom').replaceChildren(...(s.custom || []).map(rule => {
    const [type,value,target] = rule.split(',');
    const row = element('div','split-row peer');
    const btn = element('button','button secondary','移除');
    btn.disabled = app.action || !ok;
    btn.addEventListener('click',()=>changeSplit({action:'remove',kind:type==='PROCESS-NAME'?'process':'domain',value,target}));
    row.append(element('span','',value + ' → ' + target),btn);
    return row;
  }));
}
async function changeSplit(input) {
  const label = {pause:'暂停智能分流并禁用其自启，保留设备互联。之后需手动恢复。确认继续',restore:'暂停分流并切至 CPC 全局出口',resume:'恢复智能分流',enable:'启动智能分流',add:'添加规则',remove:'移除规则'}[input.action];
  if (!confirm(label+'？需要管理员权限，可能短暂断网。')) return;
  for (const id of ['ip-cn','ip-sg']) setText(id,'待检测');
  setText('split-note',''); setText('ip-compare','新加坡 CPC · TCP');
  await action('/api/split-action',input,'已更新');
}
$('split-on').addEventListener('click',()=>changeSplit({action:app.status.split.global?'resume':'enable'}));
$('split-pause').addEventListener('click',()=>changeSplit({action:'pause'}));
$('split-off').addEventListener('click',()=>changeSplit({action:'restore'}));
$('rule-kind').addEventListener('change',()=>{ $('rule-value').placeholder = $('rule-kind').value==='domain'?'例如 example.com':'例如 Example.exe'; });
$('split-form').addEventListener('submit',e=>{
  e.preventDefault();
  changeSplit({action:'add',kind:$('rule-kind').value,value:$('rule-value').value.trim(),target:$('rule-target').value});
});
$('split-check').addEventListener('click',async()=>{
  const btn = $('split-check'); btn.disabled = true; btn.textContent = '正在检测…';
  setText('split-note','正在分别访问国内、海外站点和 CPC 代理。');
  try {
    const {ips,peers} = await api('/api/split-check',{});
    drawPeers(peers);
    setText('ip-cn',ips.domestic || '未获取'); setText('ip-sg',ips.foreign || '未获取');
    const valid = ip => typeof ip==='string' && /^[0-9a-f.:]+$/i.test(ip) && /[.:]/.test(ip);
    const ready = [ips.domestic,ips.foreign,ips.cpc].every(valid);
    setText('ip-compare',!ready?'出口核验不完整':ips.foreign===ips.cpc?'与 CPC 出口一致':'与 CPC 出口不同');
    setText('split-note',new Date().toLocaleTimeString('zh-CN')+' 检测 · CPC 基准 '+(ips.cpc || '不可用')+
      (ready && ips.domestic===ips.foreign?' · 国内外出口相同，请检查线路':''));
  } catch(e) { setText('split-note','检测失败 · '+e.message); }
  finally { btn.disabled = false; btn.textContent = '检测出口与延迟'; }
});
refresh(); setInterval(() => { if (!document.hidden) refresh(); }, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
