import { startGuard } from './lib/recovery.mjs';
import { splitStatus, exits } from './lib/split-status.mjs';
import { splitAction } from './lib/split-actions.mjs';
import { existsSync } from 'node:fs';
const splitConfigured = () => existsSync(path.join(process.env.ProgramFiles || 'C:/Program Files', 'CpcSplit', 'config.yaml'));
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;
const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const PORT = Number(portArg >= 0 ? args[portArg + 1] : process.env.PANEL_PORT || 18791);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw new Error('Invalid local panel port');

const csrf = crypto.randomBytes(32).toString('hex');
let mutation = false;
async function status() {
  const split = await splitStatus();
  const mode = !split.installed ? 'absent' : split.conflict ? 'conflict' :
    split.active ? 'split' : split.global ? 'tailscale' : split.paused ? 'paused' : 'standby';
  return {version:VERSION, csrfToken:csrf, routeMode:{mode}, split};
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
  let url; try { url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  } catch { return send(res,400,{error:"URL"}); }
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
          await splitStatus(false,true);
          return send(res, 200, { ok: true, message });
        }
        if (url.pathname === '/api/refresh') return send(res,200,{ok:true,status:await status()});
        if (url.pathname === '/api/shutdown') {
          send(res,200,{ok:true});
          setTimeout(()=>{server.close();setTimeout(()=>process.exit(0),300).unref();},150);
          return;
        }
        return send(res,404,{error:'此操作已移除，请刷新控制台'});
      } finally { mutation=false; }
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

server.once('listening',()=>{
  if(PORT===18791 && process.platform==='win32' && splitConfigured())
    startGuard(splitStatus,async()=>{
      mutation=true;
      try{await splitAction({action:'resume'},true);await splitStatus(false,true)}
      finally{mutation=false}
    },()=>mutation);
});
