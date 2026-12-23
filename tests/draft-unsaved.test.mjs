// Browser draft edges of a failed caption save in the embed (breaking review of TagPilot#7): dataset switch, edit after a failure, save order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTagPilot, hostFetch, fakeIndexedDB, freeLocks } from './harness.mjs';
const tick = () => new Promise(r => setImmediate(r));
async function settle() { for (let i = 0; i < 20; i++) await tick(); }
function env() {
  const db = fakeIndexedDB(); const server = new Map(); const s = { up: false, loads: { ds: [{ name: 'one.png', b64: 'AAAA' }] } };
  const load = (extra = {}) => loadTagPilot({ protocol: 'https:', search: '?embed=1', isSecureContext: true, locks: freeLocks, indexedDB: db, ...extra,
    fetchHandler: hostFetch((url, options) => {
      if (url.startsWith('/api/tagpilot/load')) {
        const name = new URL(url, 'https://x').searchParams.get('name');
        const files = s.loads[name] || [];
        return { ok: true, status: 200, async json() { return { files }; } };
      }
      if (url === '/api/tagpilot/caption') {
        if (!s.up) return { ok: false, status: 500, async text() { return 'workspace down'; } };
        const b = JSON.parse(options.body); server.set(`${b.dataset}/${b.image}`, b.text);
        return { ok: true, status: 200, async json() { return {}; } };
      }
      return null;
    }) });
  return { db, server, s, load };
}
const prompt = p => p.elements.get('draft-restore').hidden === false;
const status = p => p.elements.get('embed-save-text').textContent;
function edit(p, item, text) { item.tags = text; p.api.hostAdapter.changed(item); p.api.render(); }

test('plain edit (no batch): failed save, reload, restore saves it', async () => {
  const e = env();
  const p = await e.load(); p.api.setName('ds');
  p.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]); p.api.render(); await settle();
  edit(p, p.api.getDataset()[0], 'my words'); await settle();
  assert.match(status(p), /^Not saved/);
  e.s.up = true;
  const q = await e.load();
  assert.equal(prompt(q), true, 'draft offered');
  q.elements.get('draft-restore').onclick(); await settle();
  assert.equal(e.server.get('ds/one.png'), 'my words');
  const r = await e.load(); assert.equal(prompt(r), false, 'cleared after save');
});

test('failed save in dataset A, host opens dataset B, reload: A caption must stay recoverable', async () => {
  const e = env();
  e.s.loads.B = [{ name: 'b.png', b64: 'AAAA' }];
  const p = await e.load(); p.api.setName('A');
  p.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]); p.api.render(); await settle();
  edit(p, p.api.getDataset()[0], 'A words'); await settle();
  assert.match(status(p), /^Not saved/);
  await p.send({ type: 'tagpilot:open', dataset: 'B' }); await settle();
  assert.equal(p.api.hostAdapter.datasetName(), 'B');
  assert.match(status(p), /not saved/i, 'away caption still unsaved in memory');
  e.s.up = true;
  const q = await e.load();
  assert.equal(prompt(q) || e.server.get('A/one.png') === 'A words', true, 'A caption is neither in a draft nor on disk');
});

test('a new edit of a failed caption keeps the draft until that save lands', async () => {
  const e = env();
  const p = await e.load({ manualTimers: true }); p.api.setName('ds');
  p.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]); p.api.render(); await settle();
  const item = p.api.getDataset()[0];
  item.tags = 'v1'; p.api.hostAdapter.changed(item);
  await p.api.hostAdapter.runSave(p.api.hostAdapter.saveKey(item)); await settle();
  assert.match(status(p), /^Not saved/);
  assert.equal(e.db.databases.get('tagpilot-embed-draft').get('draft').has('current'), true, 'draft written after failure');
  edit(p, item, 'v2'); await settle();
  assert.equal(e.db.databases.get('tagpilot-embed-draft').get('draft').has('current'), true, 'draft must stay while v2 is not on disk');
});

test('failure then quick successful newer save: no stale draft that rewrites older text', async () => {
  const e = env();
  const p = await e.load(); p.api.setName('ds');
  p.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]); p.api.render(); await settle();
  const ha = p.api.hostAdapter; const item = p.api.getDataset()[0];
  item.tags = 'v1'; ha.saves.set(ha.saveKey(item), { item, dataset: 'ds', trigger: '', dirty: true, running: false, failed: false, timer: null });
  await ha.runSave(ha.saveKey(item));
  e.s.up = true;
  item.tags = 'v2'; ha.changed(item);
  await settle();
  assert.equal(e.server.get('ds/one.png'), 'v2');
  assert.equal(status(p), 'All changes saved');
  const q = await e.load();
  if (prompt(q)) { q.elements.get('draft-restore').onclick(); await settle(); }
  assert.equal(prompt(q), false, 'no recovery prompt after everything saved');
  assert.equal(e.server.get('ds/one.png'), 'v2', 'disk keeps the newest text');
});

test('Discard of a draft with unsaved captions unlocks and clears Not saved', async () => {
  const e = env();
  const p = await e.load(); p.api.setName('ds');
  p.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]); p.api.render(); await settle();
  edit(p, p.api.getDataset()[0], 'w'); await settle();
  const q = await e.load();
  assert.match(status(q), /restore the draft/);
  q.elements.get('draft-discard').onclick(); await settle();
  assert.equal(prompt(q), false); assert.doesNotMatch(status(q), /Not saved/);
  const dirty = q.posted.filter(m => m.message.type === 'tagpilot:dirty').at(-1).message.count;
  assert.equal(dirty, 0);
  const r = await e.load(); assert.equal(prompt(r), false);
});

test('draft with unsaved captions while host sends tagpilot:open', async () => {
  const e = env(); e.s.loads.B = [{ name: 'b.png', b64: 'AAAA' }];
  const p = await e.load(); p.api.setName('ds');
  p.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]); p.api.render(); await settle();
  edit(p, p.api.getDataset()[0], 'w'); await settle();
  e.s.up = true;
  const q = await e.load();
  await q.send({ type: 'tagpilot:open', dataset: 'B' }); await settle();
  assert.equal(prompt(q), true, 'draft still offered after open');
  const r = await e.load(); assert.equal(prompt(r), true, 'draft survives the open + reload');
  r.elements.get('draft-restore').onclick(); await settle();
  assert.equal(e.server.get('ds/one.png'), 'w');
});

test('IndexedDB write failing after a failed caption save shows an error and warns on leave', async () => {
  const e = env();
  const p = await e.load(); p.api.setName('ds');
  p.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]); p.api.render(); await settle();
  const dbm = e.db.databases.get('tagpilot-embed-draft');
  dbm.get('draft').set = () => { throw new Error('QuotaExceeded'); };
  edit(p, p.api.getDataset()[0], 'w'); await settle();
  assert.match(p.elements.get('draft-status').textContent, /unavailable|QuotaExceeded/);
  const ev = { preventDefault() { this.prevented = true; } };
  p.windowListeners.beforeunload.forEach(fn => fn(ev));
  assert.equal(ev.prevented, true);
});
