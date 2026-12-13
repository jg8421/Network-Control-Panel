import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const script = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));

function page() {
  const elements = new Map();
  function el() {
    const classes = new Set();
    return { value: '', dataset: {}, textContent: '', hidden: false, disabled: false,
      classList: { toggle(name, force) { if (force) classes.add(name); else classes.delete(name); }, add(name) { classes.add(name); }, remove(name) { classes.delete(name); }, contains(name) { return classes.has(name); } },
      setAttribute() {}, addEventListener() {}, replaceChildren() {}, append() {}, showModal() {}, close() {} };
  }
  const doc = { hidden: false, addEventListener() {}, createElement: el, createTextNode: value => value,
    getElementById(id) { assert.ok(ids.has(id), `missing HTML element ${id}`); if (!elements.has(id)) elements.set(id, el()); return elements.get(id); } };
  const context = vm.createContext({ document: doc, fetch: () => new Promise(() => {}), setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, URL, Date, console });
  vm.runInContext(script, context);
  return { elements, render: status => context.renderStatus(status), get: id => doc.getElementById(id) };
}

function status(mode, online) {
  return { routeMode: { mode, available: true, exitAvailable: true, exitName: 'sample-exit', legacy: 'paused', proxyAvailable: true },
    controller: { connected: online }, capabilities: { systemProxy: true }, directRouting: {}, network: {}, systemProxy: {},
    openai: { live: [], options: [] }, general: { options: [] }, nodes: [], traffic: {}, automatic: {}, saturnQuota: { available: false } };
}

test('Tailscale mode shows its own default route and hides all Saturn panels even if Saturn is offline', () => {
  const p = page(); p.render(status('tailscale', false));
  assert.equal(p.get('tailscale-overview').classList.contains('hidden'), false);
  for (const id of ['saturn-nav', 'saturn-quota-box', 'saturn-overview', 'nodes', 'saturn-activity', 'offline-banner']) assert.equal(p.get(id).classList.contains('hidden'), true, id);
  assert.equal(p.get('tailscale-node').textContent, 'sample-exit');
  assert.equal(p.get('controller-label').textContent, 'Tailscale在线');
  assert.match(html, /国内直连未启用/);
});

test('Saturn mode restores Saturn panels and hides Tailscale overview', () => {
  const p = page(); p.render(status('saturn', true));
  assert.equal(p.get('tailscale-overview').classList.contains('hidden'), true);
  for (const id of ['saturn-nav', 'saturn-quota-box', 'saturn-overview', 'nodes', 'saturn-activity']) assert.equal(p.get(id).classList.contains('hidden'), false, id);
  assert.equal(p.get('controller-label').textContent, '代理核心在线');
});

test('split hides and locks legacy switches including on stale or conflicting state', () => {
  const p = page();
  for (const active of [true,false]) {
    const s = status(active?'split':'standby',false);
    s.split = {active,task:'启动状态',rules:['MATCH,CPC'],peers:[]};
    p.render(s);
    assert.equal(p.get('legacy-controls').classList.contains('hidden'),true);
    assert.equal(p.get('split').classList.contains('hidden'),false);
    assert.equal(p.get('rule-add').disabled,!active);
    for(const n of ['tailscale','saturn','direct']) assert.equal(p.get('mode-'+n).disabled,true);
  }
});
