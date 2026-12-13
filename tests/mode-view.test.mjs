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
  return { elements, render: status => context.renderSplit(status), get: id => doc.getElementById(id) };
}


test('manual handoff keeps other clients outside the panel',()=>{
  const p=page();
  for (const paused of [false,true]) {
    p.render({split:{installed:true,active:!paused,running:!paused,paused,peers:[],rules:[]}});
    assert.equal(p.get('split-pause').classList.contains('hidden'),paused);
    assert.equal(p.get('split-on').classList.contains('hidden'),!paused);
    assert.equal(p.get('rule-add').disabled,paused);
  }
  assert.doesNotMatch(html+script,/saturn|土星|controller-token|system-proxy|network-mode|engine-start/i);
});
