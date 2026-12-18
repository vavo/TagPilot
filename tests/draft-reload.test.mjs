// Browser draft in embed mode: an unfinished batch survives a reload, a finished or discarded one does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTagPilot, hostFetch, fakeIndexedDB, freeLocks } from './harness.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function settle() { for (let i = 0; i < 10; i++) await tick(); }

async function page(db, { embed = true, generate = () => ({ ok: true, status: 200, async json() { return { text: 'an orange robot' }; } }) } = {}) {
    const page = await loadTagPilot({ protocol: 'https:', search: embed ? '?embed=1' : '', isSecureContext: true, locks: freeLocks, indexedDB: db,
        fetchHandler: hostFetch((url, options) => url.startsWith('/api/tagpilot/generate') ? generate() : url === '/api/tagpilot/caption'
            ? { ok: true, status: 200, async json() { return {}; } } : null) });
    page.prompt = () => page.elements.get('draft-discard').hidden === false;
    return page;
}
function oneImage(p, name = 'ds') {
    p.api.setName(name);
    p.api.setDataset([{ file: { name: 'robot.png', type: 'image/png' }, tags: '', type: 'caption' }]);
}

test('a finished one-image batch leaves no recovery prompt after a reload', async () => {
    const db = fakeIndexedDB();
    const first = await page(db);
    oneImage(first);
    await first.api.startBatchCaptioning(); await settle();
    assert.equal(first.api.getDataset()[0].tags, 'an orange robot');
    const reloaded = await page(db);
    assert.equal(reloaded.prompt(), false, 'no prompt for a finished batch');
    assert.doesNotMatch(reloaded.elements.get('draft-status').textContent, /A draft of/);
});

test('an unfinished batch prompts after a reload; Discard unlocks at once and the prompt does not come back', async () => {
    const db = fakeIndexedDB();
    const first = await page(db, { generate: () => ({ ok: false, status: 500, async text() { return 'captioner down'; } }) });
    oneImage(first);
    await first.api.startBatchCaptioning(); await settle();
    const second = await page(db);
    assert.equal(second.prompt(), true, 'the unfinished batch is offered');
    second.elements.get('draft-discard').onclick(); await settle();
    assert.equal(second.prompt(), false, 'the controls unlock at once');
    assert.doesNotMatch(second.elements.get('draft-status').textContent, /A draft of/);
    const third = await page(db);
    assert.equal(third.prompt(), false, 'the discarded draft is gone');
});

test('the embed keeps a full-page draft that is not its own', async () => {
    const db = fakeIndexedDB();
    const full = await page(db, { embed: false });
    oneImage(full, 'fullpage');
    full.api.render(); await settle();
    const embed = await page(db);
    oneImage(embed, 'other');
    embed.api.render(); await settle();
    const fullAgain = await page(db, { embed: false });
    assert.equal(fullAgain.prompt(), true, 'the full-page draft is still there');
    assert.match(fullAgain.elements.get('draft-status').textContent, /A draft of fullpage/);
});
