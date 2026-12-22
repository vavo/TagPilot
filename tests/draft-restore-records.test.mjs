// Restore of the failed captions in an embed draft: old and malformed records, other datasets, gone images (breaking review of TagPilot#7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTagPilot, hostFetch, fakeIndexedDB, freeLocks } from './harness.mjs';
const tick = () => new Promise(r => setImmediate(r));
async function settle() { for (let i = 0; i < 20; i++) await tick(); }
function env() {
  const db = fakeIndexedDB(); const server = new Map(); const s = { up: false, loads: {}, fail: new Set() }; const posts = [];
  const load = (extra = {}) => loadTagPilot({ protocol: 'https:', search: '?embed=1', isSecureContext: true, locks: freeLocks, indexedDB: db, ...extra,
    fetchHandler: hostFetch((url, options) => {
      if (url.startsWith('/api/tagpilot/load')) {
        const name = new URL(url, 'https://x').searchParams.get('name');
        return { ok: true, status: 200, async json() { return { files: s.loads[name] || [] }; } };
      }
      if (url === '/api/tagpilot/caption') {
        const b = JSON.parse(options.body); posts.push(b);
        if (!s.up || s.fail.has(b.image)) return { ok: false, status: 500, async text() { return 'workspace down'; } };
        server.set(`${b.dataset}/${b.image}`, b.text);
        return { ok: true, status: 200, async json() { return {}; } };
      }
      return null;
    }) });
  return { db, server, s, load, posts };
}
const prompt = p => p.elements.get('draft-restore').hidden === false;
const status = p => p.elements.get('embed-save-text').textContent;
const stored = e => e.db.databases.get('tagpilot-embed-draft').get('draft').get('current');
async function failedDraft(e, name = 'ds', trigger = '') {
  const p = await e.load(); p.api.setName(name);
  if (trigger) { p.elements.get('trigger-word').value = trigger; }
  p.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]); p.api.render(); await settle();
  const item = p.api.getDataset()[0]; item.tags = 'w'; p.api.hostAdapter.changed(item); p.api.render(); await settle();
  return p;
}
async function withUnsaved(e, unsaved) {
  await failedDraft(e); stored(e).unsaved = unsaved; e.s.up = true;
  const q = await e.load(); return q;
}
const inertOf = q => [...q.elements.get('workspace').children].map(c => c.inert);

test('malformed unsaved: a null record next to a good one — restore finishes, unlocks and saves the good one', async () => {
  const e = env(); const q = await withUnsaved(e, [null, { dataset: 'ds', image: 'one.png', text: 'w' }]);
  assert.equal(prompt(q), true);
  let err = null; try { q.elements.get('draft-restore').onclick(); } catch (x) { err = x; } await settle();
  assert.equal(err, null, `restore threw: ${err?.message}`);
  assert.equal(prompt(q), false);
  assert.equal(e.server.get('ds/one.png'), 'w');
});

test('malformed unsaved: only a null record — nothing to recover, no prompt', async () => {
  const e = env(); const q = await withUnsaved(e, [null]);
  assert.equal(prompt(q), false);
});

test('malformed unsaved: wrong-type objects are skipped, restore finishes', async () => {
  const e = env(); const q = await withUnsaved(e, [{ dataset: 5, image: [], text: {} }, { dataset: 'ds', image: 'one.png', text: null }, 7, 'x']);
  let err = null; try { q.elements.get('draft-restore').onclick(); } catch (x) { err = x; } await settle();
  assert.equal(err, null, `restore threw: ${err?.message}`);
  assert.equal(prompt(q), false);
  assert.equal(status(q), 'All changes saved');
});

test('malformed unsaved: not an array (string / object / null)', async () => {
  for (const bad of ['one.png', { a: 1 }, null]) {
    const e = env(); await failedDraft(e); stored(e).unsaved = bad; e.s.up = true;
    const q = await e.load();
    // no pending batch and no usable unsaved: no prompt
    assert.equal(prompt(q), false, JSON.stringify(bad));
  }
});

test('old 13957e8 format (list of image names): the failed caption is still saved after restore', async () => {
  const e = env(); const q = await withUnsaved(e, ['one.png']);
  assert.equal(prompt(q), true, 'offered');
  q.elements.get('draft-restore').onclick(); await settle();
  assert.equal(e.server.get('ds/one.png'), 'w', 'old-format draft caption never sent');
});

test('requeue of a record of a dataset that is not open sends its text as is', async () => {
  const e = env(); const q = await withUnsaved(e, [{ dataset: 'other', image: 'x.png', text: 'robot, red' }]);
  q.elements.get('draft-restore').onclick(); await settle();
  assert.equal(e.server.get('other/x.png'), 'robot, red');
  const r = await e.load(); assert.equal(prompt(r), false);
});

test('requeue of an other-dataset record that fails, then the host opens that dataset: text shows, Retry sends it', async () => {
  const e = env(); e.s.loads.other = [{ name: 'x.png', b64: 'AAAA' }, { name: 'x.txt', b64: Buffer.from('ohwx, old').toString('base64') }];
  await failedDraft(e); stored(e).unsaved = [{ dataset: 'other', image: 'x.png', text: 'ohwx, new' }];
  const q = await e.load(); q.elements.get('draft-restore').onclick(); await settle();
  assert.match(status(q), /another dataset/);
  q.send({ type: 'tagpilot:open', dataset: 'other', trigger: 'ohwx' }); await settle();
  assert.equal(q.api.getDataset().find(i => i.file.name === 'x.png').tags, 'ohwx, new');
  e.s.up = true; await q.api.hostAdapter.saveAll(); await settle();
  assert.equal(e.server.get('other/x.png'), 'ohwx, new');
  const r = await e.load(); assert.equal(prompt(r), false);
});

test('trigger-only record of another dataset: sent as empty text', async () => {
  const e = env(); const q = await withUnsaved(e, [{ dataset: 'other', image: 'x.png', text: '' }]);
  q.elements.get('draft-restore').onclick(); await settle();
  assert.equal(e.server.get('other/x.png'), '');
});

test('record for an image the open dataset no longer has: no stuck state after it fails (404)', async () => {
  const e = env(); await failedDraft(e);
  stored(e).unsaved.push({ dataset: 'ds', image: 'gone.png', text: 'lost' }); e.s.up = true; e.s.fail.add('gone.png');
  const q = await e.load(); q.elements.get('draft-restore').onclick(); await settle();
  assert.equal(e.server.get('ds/one.png'), 'w');
  // The image is not in the dataset; user sees "Not saved" and Continue blocks forever?
  assert.doesNotMatch(status(q), /^Not saved/, `status: ${status(q)}`);
});

test('keep: failure then success clears; then a new failure keeps again', async () => {
  const e = env(); const p = await failedDraft(e);
  assert.ok(stored(e));
  e.s.up = true; const item = p.api.getDataset()[0]; item.tags = 'w2'; p.api.hostAdapter.changed(item); p.api.render(); await settle();
  assert.equal(stored(e), undefined, 'cleared after success');
  e.s.up = false; item.tags = 'w3'; p.api.hostAdapter.changed(item); p.api.render(); await settle();
  assert.equal(stored(e)?.unsaved?.[0]?.text, 'w3');
  e.s.up = true; const q = await e.load(); q.elements.get('draft-restore').onclick(); await settle();
  assert.equal(e.server.get('ds/one.png'), 'w3');
});

test('Discard of a draft with records of other datasets: clean status, dirty 0, no prompt next time, nothing sent', async () => {
  const e = env(); await failedDraft(e); stored(e).unsaved.push({ dataset: 'other', image: 'x.png', text: 't' });
  const q = await e.load();
  assert.match(status(q), /restore the draft to save 2 captions/);
  q.elements.get('draft-discard').onclick(); await settle();
  assert.equal(prompt(q), false); assert.doesNotMatch(status(q), /Not saved/);
  assert.equal(q.posted.filter(m => m.message.type === 'tagpilot:dirty').at(-1).message.count, 0);
  assert.equal(e.posts.filter(b => b.dataset === 'other').length, 0);
  const r = await e.load(); assert.equal(prompt(r), false);
});
