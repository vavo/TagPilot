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

// vavo's TagPilot#7 case: a caption whose save failed must survive a reload and be saved after the restore.
test('a failed caption save survives a reload; restore requeues it before the saved status and the handoff', async () => {
    const db = fakeIndexedDB();
    const server = new Map();
    let up = false, generated = 0;
    const load = () => loadTagPilot({ protocol: 'https:', search: '?embed=1', isSecureContext: true, locks: freeLocks, indexedDB: db,
        fetchHandler: hostFetch((url, options) => {
            if (url.startsWith('/api/tagpilot/load')) {
                // The workspace order changed while the draft was paused.
                return { ok: true, async json() { return { files: ['two.png', 'one.png'].map(name => ({ name, b64: 'AAAA' })) }; } };
            }
            if (url.startsWith('/api/tagpilot/generate')) {
                generated++;
                return up || generated === 1 ? { ok: true, status: 200, async json() { return { text: `caption ${generated}` }; } }
                    : { ok: false, status: 500, async text() { return 'captioner down'; } };
            }
            if (url === '/api/tagpilot/caption') {
                if (!up) return { ok: false, status: 500, async text() { return 'workspace down'; } };
                const body = JSON.parse(options.body);
                server.set(body.image, body.text);
                return { ok: true, status: 200, async json() { return {}; } };
            }
            return null;
        }) });
    const status = p => p.elements.get('embed-save-text').textContent;
    const trains = p => p.posted.filter(({ message }) => message.type === 'tagpilot:train');

    const first = await load();
    first.api.setName('ds');
    first.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' },
        { file: { name: 'two.png', type: 'image/png' }, tags: '', type: 'caption' }]);
    await first.api.startBatchCaptioning(); await settle();
    assert.match(status(first), /^Not saved/);
    assert.equal(server.size, 0);

    up = true;
    const second = await load();
    assert.equal(second.elements.get('draft-restore').hidden, false, 'the draft is offered');
    assert.match(status(second), /^Not saved/, 'the recovered caption is not called saved before the restore');
    second.elements.get('draft-restore').onclick(); await settle();
    second.elements.get('draft-resume').onclick(); await settle();
    assert.equal(status(second), 'All changes saved');
    await second.api.handleSaveToWorkspace(); await settle();
    assert.equal(trains(second).length, 1);

    const third = await load();
    assert.equal(third.elements.get('draft-restore').hidden, true, 'nothing is left to recover');
    assert.deepEqual(Object.fromEntries(server), { 'one.png': 'caption 1', 'two.png': 'caption 3' });
});

test('a requeued caption that fails again keeps "Not saved", blocks the handoff and keeps the draft', async () => {
    const db = fakeIndexedDB();
    let generated = 0;
    const load = () => loadTagPilot({ protocol: 'https:', search: '?embed=1', isSecureContext: true, locks: freeLocks, indexedDB: db,
        fetchHandler: hostFetch(url => url.startsWith('/api/tagpilot/generate')
            ? { ok: true, status: 200, async json() { return { text: `caption ${++generated}` }; } }
            : url.startsWith('/api/tagpilot/load') ? { ok: true, async json() { return { files: [{ name: 'one.png', b64: 'AAAA' }] }; } }
            : url === '/api/tagpilot/caption' ? { ok: false, status: 500, async text() { return 'workspace down'; } } : null) });
    const first = await load();
    first.api.setName('ds');
    first.api.setDataset([{ file: { name: 'one.png', type: 'image/png' }, tags: '', type: 'caption' }]);
    await first.api.startBatchCaptioning(); await settle();
    const second = await load();
    second.elements.get('draft-restore').onclick(); await settle();
    assert.match(second.elements.get('embed-save-text').textContent, /^Not saved/);
    await second.api.handleSaveToWorkspace(); await settle();
    assert.equal(second.posted.filter(({ message }) => message.type === 'tagpilot:train').length, 0, 'no handoff');
    const third = await load();
    assert.equal(third.elements.get('draft-restore').hidden, false, 'the draft is still offered');
    third.elements.get('draft-restore').onclick(); await settle();
    assert.equal(third.api.getDataset()[0].tags, 'caption 1');
});
