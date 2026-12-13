import { splitStatus, exits } from './lib/split-status.mjs';
import { splitAction } from './lib/split-actions.mjs';
import { existsSync } from 'node:fs';
const splitConfigured = () => existsSync(path.join(process.env.ProgramFiles || 'C:/Program Files', 'CpcSplit', 'config.yaml'));
import { startDirectGuard } from './lib/direct-guard.mjs';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { api, discover, localUrl, oldChatGptConnections, summarize, testNodes } from './lib/controller.mjs';
import { GPT_GROUP, ORDINARY_GROUP, PROBE_GROUP, SPEED_HOST, containsHongKong } from './lib/regions.mjs';
import { startAutoRoute } from './lib/auto-route.mjs';
import { ordinaryTarget, startNetworkRoute } from './lib/network-route.mjs';
import { exists, jsonFile, atomicWrite, systemProxy, saturnPaths, setSystemProxy, startEngine, bridgePaths, routeStatus, controlRoute, setFixedRoute, protectToken, unprotectToken } from './lib/windows.mjs';
import { windowsSwitch, readSaturnQuota } from './lib/route-switch.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;
const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const PORT = Number(portArg >= 0 ? args[portArg + 1] : process.env.PANEL_PORT || 18791);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw new Error('Invalid local panel port');
const STATE = process.env.PANEL_STATE_DIR || path.join(process.env.LOCALAPPDATA || ROOT, 'JerryNetworkPanel');
const routeSwitch = windowsSwitch(STATE);
const settingsPath = path.join(STATE, 'settings.json');
const csrf = crypto.randomBytes(32).toString('hex');
let settings = await jsonFile(settingsPath) || {};
let token = process.env.PANEL_CONTROLLER_TOKEN || '';
if (!token && settings.encryptedToken) { try { token = await unprotectToken(settings.encryptedToken); } catch { token = ''; } }
if (settings.controllerUrl) { try { settings.controllerUrl = localUrl(settings.controllerUrl); } catch { delete settings.controllerUrl; } }
let found = null, statusPromise = null, lastDiscovery = 0, mutation = false, autoBusy = false, trafficSample = null;
const directGuard = startDirectGuard(STATE, { canRun: () => !splitConfigured() && !mutation && !autoBusy, preferredGpt: () => settings.gptSelection, preferGptOnly: () => settings.ordinaryMode === 'gpt-only' });
const delays = new Map();

function publicSettings() { return { controllerUrl: settings.controllerUrl || found?.url || '', tokenConfigured: !!token }; }
async function saveSettings(next) { await atomicWrite(settingsPath, JSON.stringify(next, null, 2) + '\n'); settings = next; }
async function refresh(discoverMore = false) {
  if (discoverMore) found = null;
  if (!found) {
    if (!discoverMore && Date.now() - lastDiscovery < 3500) throw new Error('后台未连接，点击自动查找或启动后台。');
    lastDiscovery = Date.now(); found = await discover(settings, token, discoverMore);
  }
  return found;
}
async function readRouting(f) {
  const [config, proxyData, rules] = await Promise.all([
    api(f.url, token, '/configs'), api(f.url, token, '/proxies'), api(f.url, token, '/rules')
  ]);
  const live = { ...f, config, proxies: proxyData.proxies };
  return { live, rules, clean: summarize(live, rules, {}, null) };
}
function supportsAutomatic(f, rules, clean) {
  return f.url === directGuard.health.controllerUrl && clean.openai.reconnectAvailable
    && f.proxies[PROBE_GROUP]?.type === 'Selector'
    && rules.rules?.find(rule => rule.payload === SPEED_HOST && /domain/i.test(rule.type))?.proxy === PROBE_GROUP;
}
async function setSelector(f, group, name) {
  const key = '/proxies/' + encodeURIComponent(group);
  await api(f.url, token, key, 'PUT', { name });
  if ((await api(f.url, token, key)).now !== name) throw new Error('后台没有确认线路切换');
}
async function applyOrdinary(f, target) {
  const current = await api(f.url, token, '/proxies/' + encodeURIComponent(ORDINARY_GROUP));
  if (!current.all?.includes(target)) throw new Error('普通网页出口没有对应选项');
  if (current.now !== target) await setSelector(f, ORDINARY_GROUP, target);
}
const networkRoute = startNetworkRoute({
  supported: () => !splitConfigured() && !!directGuard.health.controllerUrl,
  apply: async region => {
    if (mutation || autoBusy) return;
    mutation = true;
    try {
      await directGuard.wait();
      const f = await refresh();
      if (f.url === directGuard.health.controllerUrl)
        await applyOrdinary(f, ordinaryTarget(region, settings.ordinaryMode));
    } finally { mutation = false; }
  }
});
async function closeOldChatGpt(f, connections, target) {
  const ids = [...new Set(oldChatGptConnections(connections, target).map(connection => connection.id))];
  let accepted = 0;
  for (let i = 0; i < ids.length; i += 8) {
    const batch = await Promise.allSettled(ids.slice(i, i + 8).map(id =>
      api(f.url, token, '/connections/' + encodeURIComponent(id), 'DELETE', undefined, 2500)));
    accepted += batch.filter(result => result.status === 'fulfilled').length;
  }
  return { requested: ids.length, accepted, unconfirmed: ids.length - accepted };
}
const autoRoute = startAutoRoute({
  setBusy: value => { autoBusy = value; },
  read: async () => {
    if (splitConfigured() || mutation || !settings.autoChatGpt || settings.ordinaryMode === 'gpt-only') return null;
    await directGuard.wait();
    if (mutation || !settings.autoChatGpt || settings.ordinaryMode === 'gpt-only') return null;
    const { live, rules, clean } = await readRouting(await refresh());
    if (!supportsAutomatic(live, rules, clean)) return null;
    const options = new Set(clean.openai.options.filter(name => live.proxies[PROBE_GROUP].all.includes(name)));
    return { found: live, token, node: clean.openai.configured, candidates: clean.nodes.filter(node => options.has(node.name)) };
  },
  promote: async (context, node) => {
    if (mutation || !settings.autoChatGpt || settings.ordinaryMode === 'gpt-only' || found?.url !== context.found.url) return false;
    mutation = true;
    try {
      const { live, rules, clean } = await readRouting(context.found);
      if (!supportsAutomatic(live, rules, clean) || clean.openai.configured !== context.node
        || !clean.openai.options.includes(node) || !clean.nodes.some(candidate => candidate.name === node)) return false;
      await setSelector(live, GPT_GROUP, node);
      await saveSettings({ ...settings, gptSelection: node });
      const connections = await api(live.url, token, '/connections');
      await closeOldChatGpt(live, connections, node);
      return true;
    } finally { mutation = false; }
  }
});
async function status(force = false) {
  if (statusPromise) return statusPromise;
  statusPromise = (async () => {
    const [sys, route, saturn, routeFile, hasGuard, routeMode, quota, split] = await Promise.all([systemProxy(force), routeStatus(), saturnPaths(), jsonFile(bridgePaths.routeFile), exists(bridgePaths.guard), routeSwitch.get(force), splitConfigured() ? null : readSaturnQuota(), splitStatus(force)]);
    const base = { directRouting: directGuard.health, version: VERSION, csrfToken: csrf, settings: publicSettings(), systemProxy: { enabled: sys.enabled, server: (sys.server || '').replace(/[^;\s]*@/g, '***@'), available: sys.available }, route, capabilities: { fixedRoute: hasGuard && !!routeFile, routeControl: route.available, engineStart: !!saturn, systemProxy: !!saturn?.sysproxy }, traffic: { upBps: 0, downBps: 0 }, nodes: [], general: {}, openai: { configured: routeFile?.proxy || null, source: '后台未连接', live: [], fixedSupported: hasGuard && !!routeFile } };
    base.routeMode = routeMode;
    base.saturnQuota = quota;
    if (split.installed || splitConfigured()) {
      const conflict = split.active && (routeMode.mode !== 'direct' || sys.enabled);
      base.split = { ...split, installed: true, conflict };
      base.routeMode = { ...routeMode, previous: routeMode.mode,
        mode: conflict ? 'conflict' : split.active ? 'split' : 'standby' };
      base.controller = { connected: false };
      return base;
    }
    try {
      const f = await refresh();
      const [config, proxyData, rules, connections] = await Promise.all([api(f.url, token, '/configs'), api(f.url, token, '/proxies'), api(f.url, token, '/rules'), api(f.url, token, '/connections')]);
      found = { ...f, config, proxies: proxyData.proxies };
      const clean = summarize(found, rules, connections, hasGuard ? routeFile : null);
      const now = Date.now();
      if (trafficSample && trafficSample.url === f.url) { const secs = (now - trafficSample.at) / 1000; if (secs > 0) base.traffic = { upBps: Math.max(0, (clean.totals.upload - trafficSample.upload) / secs), downBps: Math.max(0, (clean.totals.download - trafficSample.download) / secs) }; }
      trafficSample = { ...clean.totals, at: now, url: f.url };
      delete clean.totals;
      clean.nodes = clean.nodes.map(n => ({ ...n, delay: delays.has(n.name) ? delays.get(n.name) : n.delay }));
      return { ...base, ...clean, openai: { ...clean.openai, fixedSupported: clean.openai.managed || base.capabilities.fixedRoute },
        automatic: { ...autoRoute.state, available: supportsAutomatic(found, rules, clean), enabled: settings.autoChatGpt === true },
        network: { ...networkRoute.state, available: clean.general.networkManaged && f.url === directGuard.health.controllerUrl,
          auto: !['manual','gpt-only'].includes(settings.ordinaryMode),
          gptOnly: clean.general.gptOnly, directRequested: settings.ordinaryMode === 'gpt-only' },
        controller: { connected: true, url: f.url, version: f.version }, settings: publicSettings(), updatedAt: new Date().toISOString() };
    } catch (e) {
      found = null;
      return { ...base, controller: { connected: false, url: settings.controllerUrl || '', error: e.message || '后台不可用' }, updatedAt: new Date().toISOString() };
    }
  })();
  try { return await statusPromise; } finally { statusPromise = null; }
}
function send(res, code, object) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }); res.end(JSON.stringify(object));
}
async function body(req) {
  let bytes = 0, chunks = [];
  for await (const chunk of req) { bytes += chunk.length; if (bytes > 16384) throw new Error('提交内容过大'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new Error('提交格式无效'); }
}
function requireMutation(req) {
  const origin = req.headers.origin;
  if (origin && ![`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`].includes(origin)) throw new Error('请在本机面板中操作');
  if (req.headers['x-panel-request'] !== '1' || req.headers['x-csrf-token'] !== csrf) throw new Error('页面已失效，请刷新后再试');
}
const server = http.createServer(async (req, res) => {
  const host = req.headers.host;
  if (![ `127.0.0.1:${PORT}`, `localhost:${PORT}` ].includes(host)) return send(res, 403, { error: 'Only the local panel address is accepted' });
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { app: 'jerry-network-panel', ok: true, version: VERSION });
    if (req.method === 'GET' && url.pathname === '/api/status') return send(res, 200, await status());
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      try { requireMutation(req); } catch (e) { return send(res, 403, { error: e.message }); }
      if (mutation) return send(res, 409, { error: '上一个操作仍在进行，请稍候' });
      mutation = true;
      try {
        const input = await body(req);
        if (url.pathname === '/api/split-check') {
          const [snapshot, ips] = await Promise.all([splitStatus(true), exits()]);
          return send(res, 200, { ok: true, peers: snapshot.peers, ips });
        }
        if (url.pathname === '/api/split-action') {
          if (!splitConfigured()) throw new Error('未找到本机分流配置');
          const message = await splitAction(input);
          await Promise.all([splitStatus(true), routeSwitch.get(true)]);
          return send(res, 200, { ok: true, message });
        }
        if (!['/api/refresh','/api/shutdown'].includes(url.pathname)
            && (splitConfigured() || (await splitStatus()).installed))
          return send(res, 409, { error: '已安装智能分流，请刷新页面后从分流面板操作。' });
        if (url.pathname === '/api/settings') {
          const next = { ...settings };
          if (typeof input.controllerUrl !== 'string' || input.controllerUrl.length > 200) throw new Error('控制接口地址无效');
          next.controllerUrl = input.controllerUrl.trim() ? localUrl(input.controllerUrl.trim()) : '';
          let nextToken = token;
          if (input.clearToken === true) { next.encryptedToken = ''; nextToken = ''; }
          else if (typeof input.token === 'string' && input.token) { if (input.token.length > 4096 || /[\r\n]/.test(input.token)) throw new Error('密钥格式无效'); next.encryptedToken = await protectToken(input.token); nextToken = input.token; }
          await saveSettings(next); token = nextToken; found = null; lastDiscovery = 0;
          return send(res, 200, { ok: true, message: '设置已保存', settings: publicSettings() });
        }
        if (url.pathname === '/api/refresh') { if (input.discover) { found = null; lastDiscovery = 0; try { await refresh(true); } catch {} } return send(res, 200, { ok: true, status: await status(true) }); }
        if (url.pathname === '/api/engine/start') { await startEngine(); found = null; lastDiscovery = 0; return send(res, 200, { ok: true, message: '已请求启动后台，稍候刷新即可' }); }
        if (url.pathname === '/api/network-mode') { const result = await routeSwitch.change(input.mode); return send(res, 200, { ok: true, routeMode: result }); }
        if (url.pathname === '/api/route') { await controlRoute(input.mode); return send(res, 200, { ok: true, message: input.mode === 'Resume' ? '已提交恢复请求，请等待状态刷新' : '已提交暂停请求' }); }
        if (url.pathname === '/api/system-proxy') { if (typeof input.enabled !== 'boolean') throw new Error('连接选项无效'); const f = input.enabled ? await refresh() : null; await setSystemProxy(input.enabled, f?.config.port || f?.config['mixed-port'] || 0); return send(res, 200, { ok: true, message: input.enabled ? '系统代理已连接' : '系统代理已断开；专用远程通道单独控制' }); }
        if (url.pathname === '/api/shutdown') { send(res, 200, { ok: true }); setTimeout(() => { server.close(); setTimeout(() => process.exit(0), 300).unref(); }, 150); return; }
        const f = await refresh();
        if (url.pathname === '/api/ordinary-direct') {
          await directGuard.wait();
          const { live, clean } = await readRouting(f);
          if (f.url !== directGuard.health.controllerUrl || !clean.general.networkManaged || !clean.openai.reconnectAvailable)
            throw new Error('当前核心不支持独立的 GPT 代理与普通直连');
          await directGuard.setGptOnly(true);
          try { await saveSettings({ ...settings, ordinaryMode: 'gpt-only' }); }
          catch (e) { await directGuard.setGptOnly(settings.ordinaryMode === 'gpt-only'); throw e; }
          return send(res, 200, { ok: true, message: 'Direct 已开启：仅 GPT 新连接使用代理，其余直连。已建立的连接保持原线路。' });
        }
        if (url.pathname === '/api/auto-ordinary') {
          await directGuard.wait();
          const { live, clean } = await readRouting(f);
          if (f.url !== directGuard.health.controllerUrl || !clean.general.networkManaged) throw new Error('当前核心尚未准备好网络分流');
          if (settings.ordinaryMode === 'gpt-only' || clean.general.gptOnly) await directGuard.setGptOnly(false);
          await applyOrdinary(live, ordinaryTarget(networkRoute.state.region, false));
          await saveSettings({ ...settings, ordinaryMode: 'auto' });
          return send(res, 200, { ok: true, message: '普通网页已恢复按网络选线' });
        }
        if (url.pathname === '/api/automatic-chatgpt') {
          if (typeof input?.enabled !== 'boolean') throw new Error('自动换线选项无效');
          await directGuard.wait();
          const { live, rules, clean } = await readRouting(f);
          if (input.enabled && !supportsAutomatic(live, rules, clean)) throw new Error('当前代理核心尚未准备好自动换线');
          const next = { ...settings, autoChatGpt: input.enabled };
          if (input.enabled) {
            await setSelector(live, GPT_GROUP, clean.openai.configured);
            next.gptSelection = clean.openai.configured;
          }
          await saveSettings(next);
          if (input.enabled) setTimeout(() => autoRoute.run(), 100).unref();
          return send(res, 200, { ok: true, message: input.enabled ? 'ChatGPT 自动换线已开启' : 'ChatGPT 自动换线已关闭' });
        }
        if (url.pathname === '/api/reconnect-chatgpt') {
          await directGuard.wait();
          const [config, proxyData, rules, connections] = await Promise.all([
            api(f.url, token, '/configs'), api(f.url, token, '/proxies'),
            api(f.url, token, '/rules'), api(f.url, token, '/connections')
          ]);
          const { openai } = summarize({ ...f, config, proxies: proxyData.proxies }, rules, connections, null);
          if (!openai.reconnectAvailable) throw new Error('当前规则无法确认 ChatGPT 的新线路');
          if (input?.expectedNode !== openai.configured) return send(res, 409, { error: 'ChatGPT 新线路已变化，确认新线路后再试' });
          return send(res, 200, { ok: true, ...await closeOldChatGpt(f, connections, openai.configured) });
        }
        if (url.pathname === '/api/test') {
          const valid = summarize(f, {}, {}, null).nodes.map(n => n.name);
          const names = input.nodes === undefined ? valid : input.nodes;
          if (!Array.isArray(names) || names.length > 100 || names.some(n => typeof n !== 'string' || !valid.includes(n))) throw new Error('请选择现有线路进行测速');
          const results = await testNodes(f, token, [...new Set(names)]);
          for (const r of results) delays.set(r.name, r.delay);
          return send(res, 200, { ok: true, results });
        }
        if (url.pathname === '/api/select') {
          const { node, scope } = input;
          await directGuard.wait();
          const current = await api(f.url, token, '/proxies'); f.proxies = current.proxies;
          if (typeof node !== 'string' || !Object.hasOwn(f.proxies, node) || !['openai', 'general'].includes(scope)) throw new Error('线路选择无效');
          if (containsHongKong(f.proxies, node)) throw new Error('香港线路及包含香港的线路组已禁用');
          const [rules, config] = await Promise.all([api(f.url,token,'/rules'), api(f.url,token,'/configs')]);
          const selected = summarize({ ...f, config }, rules, {}, null);
          const group = scope === 'general' ? selected.general.group : selected.openai.managed ? GPT_GROUP : null;
          if (group) {
            if (!f.proxies[group]?.all?.includes(node)) throw new Error('这条线路不属于当前选择组');
            if (scope === 'general' && (settings.ordinaryMode === 'gpt-only' || selected.general.gptOnly)) await directGuard.setGptOnly(false);
            await setSelector(f, group, node);
            if (group === GPT_GROUP && f.url === directGuard.health.controllerUrl) await saveSettings({ ...settings, gptSelection: node, autoChatGpt: false });
            if (scope === 'general' && selected.general.networkManaged && f.url === directGuard.health.controllerUrl) {
              await applyOrdinary(f, group);
              await saveSettings({ ...settings, ordinaryMode: 'manual' });
            }
          } else if (scope === 'openai') {
            if (f.proxies[node].all || ['DIRECT','REJECT','COMPATIBLE','PASS'].includes(node)) throw new Error('ChatGPT 专用线路需要具体节点');
            await setFixedRoute(node, async () => {
              const rules = await api(f.url, token, '/rules');
              const domains = ['openai.com','chatgpt.com','oaistatic.com','oaiusercontent.com','oaistatsig.com'];
              if (!domains.every(d => rules.rules.find(r => r.payload === d)?.proxy === node)) throw new Error('后台规则尚未全部更新');
            });
          } else throw new Error('未找到普通线路选择组');
          return send(res, 200, { ok: true, message: '已更新新连接的线路。正在使用的连接会保留原线路，直到重新建立。' });
        }
        return send(res, 404, { error: '没有这个操作' });
      } finally { mutation = false; }
    }
    const assets = { '/': ['index.html','text/html; charset=utf-8'], '/index.html': ['index.html','text/html; charset=utf-8'], '/app.js': ['app.js','text/javascript; charset=utf-8'], '/styles.css': ['styles.css','text/css; charset=utf-8'] };
    const asset = assets[url.pathname];
    if (req.method === 'GET' && asset) {
      const data = await fs.readFile(path.join(ROOT, 'public', asset[0]));
      res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'" }); return res.end(data);
    }
    send(res, 404, { error: '页面不存在' });
  } catch (e) { send(res, 400, { error: e.message || '操作未完成，请刷新重试' }); }
});
server.requestTimeout = 180000;
server.headersTimeout = 15000;
server.listen(PORT, '127.0.0.1', () => console.log(`线路控制台 http://127.0.0.1:${PORT}`));
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? '面板端口已被使用，请从一键启动入口打开。' : '无法启动本机面板'); process.exitCode = 1; });
