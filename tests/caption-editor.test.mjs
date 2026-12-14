// The v6 caption editor in embed mode: filter, trigger switch with Undo, bulk edit, caption one image again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTagPilot, hostFetch, deferred } from './harness.mjs';

const file = (name, text) => [{ name: `${name}.png`, mime: 'image/png', b64: 'AAAA' }, ...(text === null ? [] : [{ name: `${name}.txt`, b64: btoa(text) }])];
const loadAnswer = (files) => ({ ok: true, status: 200, async json() { return { files }; } });

async function editor(files, extra = {}) {
    const page = await loadTagPilot({ protocol: 'https:', search: '?embed=1', ...extra,
        fetchHandler: hostFetch((url, options) => url.startsWith('/api/tagpilot/load') ? loadAnswer(files) : extra.api?.(url, options)) });
    page.send({ type: 'tagpilot:open', dataset: 'robots', trigger: 'rbt', ...extra.open });
    await new Promise(resolve => setImmediate(resolve));
    page.tags = () => [...page.api.getDataset()].map(item => item.tags);
    page.byName = name => page.api.getDataset().find(item => item.file.name === `${name}.png`);
    return page;
}

const robots = () => [...file('a', 'rbt, red robot'), ...file('b', 'rbt, blue robot'), ...file('c', 'rbt'), ...file('d', null)];

test('the filter shows all, only labeled or only unlabeled images, and a new filter clears the selection', async () => {
    const page = await editor(robots());
    const names = () => [...page.api.visibleItems()].map(item => item.file.name);
    assert.deepEqual(names(), ['a.png', 'b.png', 'c.png', 'd.png']);
    page.api.setSelected(page.byName('a').id, true);
    page.api.setCaptionFilter('unlabeled');
    assert.deepEqual(names(), ['c.png', 'd.png'], 'a caption that is only the trigger word counts as no caption');
    assert.equal(page.api.hostAdapter.selected.size, 0);
    page.api.setCaptionFilter('labeled');
    assert.deepEqual(names(), ['a.png', 'b.png']);
    page.api.setCaptionFilter('nonsense');
    assert.equal(page.api.hostAdapter.filter, 'labeled', 'an unknown filter is ignored');
});

test('select all selects only the images the filter shows, and a second press clears them', async () => {
    const page = await editor(robots());
    page.api.setCaptionFilter('labeled');
    page.api.selectAllVisible();
    assert.deepEqual([...page.api.hostAdapter.selected].sort(), [page.byName('a').id, page.byName('b').id].sort());
    page.api.selectAllVisible();
    assert.equal(page.api.hostAdapter.selected.size, 0);
});

test('the trigger switch starts on when every caption starts with the trigger, and off when one does not', async () => {
    assert.equal((await editor(robots())).api.hostAdapter.triggerFirst, true);
    assert.equal((await editor([...file('a', 'rbt, red robot'), ...file('b', 'blue robot')])).api.hostAdapter.triggerFirst, false);
});

test('trigger off takes the word out of captioned images only, and Undo puts each one back', async () => {
    const page = await editor(robots());
    page.api.setTriggerFirst(false);
    assert.deepEqual(page.tags(), ['red robot', 'blue robot', 'rbt', 'rbt'], 'images without a caption keep their trigger-only text');
    assert.equal(page.api.hostAdapter.triggerFirst, false);
    page.api.undoTriggerFirst();
    assert.deepEqual(page.tags(), ['rbt, red robot', 'rbt, blue robot', 'rbt', 'rbt']);
    assert.equal(page.api.hostAdapter.triggerFirst, true);
    assert.equal(page.api.hostAdapter.triggerUndo, null);
});

test('Undo keeps a caption that you edited after the switch', async () => {
    const page = await editor([...file('a', 'red robot'), ...file('b', 'blue robot')]);
    page.api.setTriggerFirst(true);
    assert.deepEqual(page.tags(), ['rbt, red robot', 'rbt, blue robot']);
    page.byName('b').tags = 'rbt, blue robot on grass';
    page.api.undoTriggerFirst();
    assert.deepEqual(page.tags(), ['red robot', 'rbt, blue robot on grass']);
});

test('the trigger switch and Undo do nothing while a batch runs', async () => {
    const page = await editor(robots());
    page.api.setBusy(true);
    page.api.setTriggerFirst(false);
    assert.deepEqual(page.tags(), ['rbt, red robot', 'rbt, blue robot', 'rbt', 'rbt']);
    assert.equal(page.api.hostAdapter.triggerFirst, true);
});

test('Replace changes only the selected captioned images', async () => {
    const page = await editor(robots());
    for (const name of ['a', 'c', 'd']) page.api.setSelected(page.byName(name).id, true);
    page.context.document.getElementById('embed-find').value = 'robot';
    page.context.document.getElementById('embed-replace').value = 'android';
    page.api.bulkEdit('replace');
    assert.deepEqual(page.tags(), ['rbt, red android', 'rbt, blue robot', 'rbt', 'rbt'], 'b is not selected; c and d have no caption');
});

test('Append adds the words once, to the end of each selected caption', async () => {
    const page = await editor([...file('a', 'rbt, red robot.'), ...file('b', 'rbt, blue robot, plain background')]);
    page.api.selectAllVisible();
    page.context.document.getElementById('embed-append').value = '  plain background ';
    page.api.bulkEdit('append');
    assert.deepEqual(page.tags(), ['rbt, red robot, plain background', 'rbt, blue robot, plain background']);
    page.api.bulkEdit('append');
    assert.deepEqual(page.tags(), ['rbt, red robot, plain background', 'rbt, blue robot, plain background'], 'a second press adds nothing');
});

test('a bulk edit with an empty field or during a batch changes nothing', async () => {
    const page = await editor(robots());
    page.api.selectAllVisible();
    page.api.bulkEdit('replace');
    page.api.bulkEdit('append');
    page.context.document.getElementById('embed-find').value = 'robot';
    page.api.setBusy(true);
    page.api.bulkEdit('replace');
    assert.deepEqual(page.tags(), ['rbt, red robot', 'rbt, blue robot', 'rbt', 'rbt']);
});

test('the parent names the train button; a bad name keeps the default', async () => {
    const named = await editor(robots(), { open: { next: 'Continue to Runs' } });
    assert.equal(named.api.hostAdapter.nextLabel, 'Continue to Runs');
    for (const next of [42, null, ['x'], { a: 1 }, '', '   ', 'x'.repeat(41), 'Go\nnow']) {
        const page = await editor(robots(), { open: { next } });
        assert.equal(page.api.hostAdapter.nextLabel, 'Save & train', JSON.stringify(next));
    }
});

var captionAnswer = (text, gate) => async (url) => {
    if (url !== '/api/tagpilot/generate') return null;
    if (gate) await gate.promise;
    return { ok: true, status: 200, async json() { return { text }; } };
};

test('captioning one image again puts the trigger first only while the switch is on', async () => {
    const on = await editor(robots(), { selectedModel: 'local', api: captionAnswer('a red robot') });
    on.api.hostAdapter.setCaptioner('local');
    await on.api.captionSingle(on.byName('d').id);
    assert.equal(on.byName('d').tags, 'rbt, a red robot');
    on.api.setTriggerFirst(false);
    await on.api.captionSingle(on.byName('d').id);
    assert.equal(on.byName('d').tags, 'a red robot');
});

test('a caption that arrives after you edited the image keeps your edit', async () => {
    const gate = deferred();
    const page = await editor(robots(), { api: captionAnswer('late caption', gate) });
    page.api.hostAdapter.setCaptioner('local');
    const running = page.api.captionSingle(page.byName('a').id);
    await new Promise(resolve => setImmediate(resolve));
    page.byName('a').tags = 'rbt, my own words';
    gate.resolve();
    await running;
    assert.equal(page.byName('a').tags, 'rbt, my own words');
});

test('standalone mode ignores the editor filter and shows every image', async () => {
    const page = await loadTagPilot({ protocol: 'file:' });
    page.api.setDataset([{ file: { name: 'a.png' }, tags: '', type: 'tags' }]);
    page.api.hostAdapter.filter = 'labeled';
    assert.equal(page.api.visibleItems().length, 1);
});

test('the full page in a frame keeps adding the trigger word after a load, whatever the captions are', async () => {
    const page = await loadTagPilot({ protocol: 'https:', search: '', fetchHandler: hostFetch((url) => url.startsWith('/api/tagpilot/load')
        ? loadAnswer([...file('a', 'red robot'), ...file('b', null)]) : captionAnswer('a robot')(url)) });
    await page.api.hostAdapter.loadDataset('robots');
    assert.equal(page.api.hostAdapter.embed, false);
    assert.equal(page.api.hostAdapter.triggerFirst, true, 'the switch is hidden on the full page, so it must stay on');
    const input = page.context.document.getElementById('trigger-word-input');
    input.value = 'rbt';
    input.listeners.input.forEach(fn => fn({ target: input }));
    assert.deepEqual([...page.api.getDataset()].map(item => item.tags), ['rbt, red robot', 'rbt']);
});

test('a failed tagpilot:open keeps the open dataset, its trigger, its counts and its selection', async () => {
    let fail = false;
    const page = await editor(robots(), { api: (url) => null });
    page.context.fetch = async (url, options) => {
        if (url.startsWith('/api/tagpilot/load') && fail) return { ok: false, status: 404, async json() { return { detail: 'Dataset not found' }; }, async text() { return 'Dataset not found'; } };
        if (url.startsWith('/api/tagpilot/load')) return loadAnswer(robots());
        return { ok: true, status: 200, async json() { return {}; } };
    };
    page.api.setSelected(page.byName('a').id, true);
    page.api.setCaptionFilter('labeled');
    page.api.setSelected(page.byName('b').id, true);
    fail = true;
    page.send({ type: 'tagpilot:open', dataset: 'cats', trigger: 'cat', next: 'Other' });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.api.getTrigger(), 'rbt');
    assert.equal(page.api.hostAdapter.filter, 'labeled');
    assert.equal(page.api.hostAdapter.selected.size, 1);
    assert.equal(page.api.hostAdapter.nextLabel, 'Save & train');
    assert.equal(page.context.document.getElementById('embed-count').textContent, '2 of 4', 'the trigger-only images still count as missing');
    assert.equal(page.context.document.getElementById('embed-intro').hidden, true, 'no "no images yet" next to the load error');
});

test('a later tagpilot:open without next goes back to the default button name', async () => {
    const page = await editor(robots(), { open: { next: 'Continue to Runs' } });
    page.send({ type: 'tagpilot:open', dataset: 'robots', trigger: 'rbt' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.api.hostAdapter.nextLabel, 'Save & train');
});

test('images leaving the filter are no longer targets for bulk edits', async () => {
    const page = await editor(robots());
    page.api.setCaptionFilter('unlabeled');
    page.api.selectAllVisible();
    page.byName('c').tags = 'rbt, now captioned';
    page.byName('d').tags = 'rbt, also captioned';
    assert.equal(page.api.visibleItems().length, 0);
    page.api.hostAdapter.refresh();
    const button = page.context.document.getElementById('embed-select-all');
    assert.equal(button.disabled, true);
    page.context.document.getElementById('embed-append').value = 'extra';
    page.api.bulkEdit('append');
    assert.equal(page.byName('c').tags, 'rbt, now captioned');
    assert.equal(page.byName('d').tags, 'rbt, also captioned');
    assert.equal(page.api.hostAdapter.selected.size, 0);
});

test('a caption that arrives after another dataset opened changes nothing in the new one', async () => {
    const gate = deferred();
    const page = await editor(robots(), { api: captionAnswer('late caption', gate) });
    page.api.hostAdapter.setCaptioner('local');
    const running = page.api.captionSingle(page.byName('a').id);
    await new Promise(resolve => setImmediate(resolve));
    page.send({ type: 'tagpilot:open', dataset: 'robots', trigger: 'rbt' });
    await new Promise(resolve => setImmediate(resolve));
    const fresh = page.byName('a');
    fresh.processing = 'Captioning';
    gate.resolve();
    await running;
    assert.equal(fresh.tags, 'rbt, red robot');
    assert.equal(fresh.processing, 'Captioning', 'the old request does not clear the state of the new item');
});

test('a caption that starts with a longer word than the trigger still gets the trigger', async () => {
    const page = await editor([...file('a', 'cat, a cat'), ...file('b', null)], { open: { trigger: 'cat' }, api: captionAnswer('caterpillar on a leaf') });
    page.api.hostAdapter.setCaptioner('local');
    await page.api.captionSingle(page.byName('b').id);
    assert.equal(page.byName('b').tags, 'cat, caterpillar on a leaf');
});

test('the switch keeps one trigger word, also when it is not first or has spaces before its comma', async () => {
    const page = await editor([...file('a', 'rbt , red robot'), ...file('b', 'red robot, rbt, blue'), ...file('c', 'rbt, red, rbt')]);
    page.api.setTriggerFirst(true);
    assert.deepEqual(page.tags(), ['rbt, red robot', 'rbt, red robot, blue', 'rbt, red']);
    page.api.setTriggerFirst(false);
    assert.deepEqual(page.tags(), ['red robot', 'red robot, blue', 'red']);
});

test('a trigger word with a comma counts as one word', async () => {
    const page = await editor([...file('a', 'rbt, bot, red robot'), ...file('b', 'blue robot')], { open: { trigger: 'rbt, bot' } });
    page.api.setTriggerFirst(true);
    page.api.setTriggerFirst(true);
    assert.deepEqual(page.tags(), ['rbt, bot, red robot', 'rbt, bot, blue robot']);
});

test('a failed open keeps the image URLs of the open dataset', async () => {
    let fail = false, revoked = 0;
    const page = await editor(robots());
    page.context.URL.revokeObjectURL = () => { revoked++; };
    page.context.fetch = async (url) => url.startsWith('/api/tagpilot/load') && fail
        ? { ok: false, status: 500, async json() { return {}; }, async text() { return 'boom'; } }
        : url.startsWith('/api/tagpilot/load') ? loadAnswer(robots()) : { ok: true, status: 200, async json() { return {}; } };
    fail = true;
    page.send({ type: 'tagpilot:open', dataset: 'cats' });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(revoked, 0);
});

test('two opens that finish out of order: the newer one wins', async () => {
    const first = deferred();
    const page = await editor(robots());
    page.context.fetch = async (url) => {
        if (url.includes('name=old')) { await first.promise; return loadAnswer(file('old', 'rbt, old')); }
        if (url.includes('name=new')) return loadAnswer(file('new', 'rbt, new'));
        return { ok: true, status: 200, async json() { return {}; } };
    };
    page.send({ type: 'tagpilot:open', dataset: 'old', trigger: 'rbt', next: 'Old' });
    await new Promise(resolve => setImmediate(resolve));
    page.send({ type: 'tagpilot:open', dataset: 'new', trigger: 'rbt', next: 'New' });
    for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
    first.resolve();
    for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...page.api.getDataset()].map(item => item.file.name), ['new.png']);
    assert.equal(page.api.hostAdapter.nextLabel, 'New');
});

test('a comma-separated trigger alone cannot unlock training', async () => {
    const page = await editor([...file('a', null), ...file('b', 'rbt,bot')], { open: { trigger: 'rbt, bot' } });
    assert.equal(page.elements.get('embed-count').textContent, '0 of 2');
    assert.equal(page.elements.get('save-training-button').hidden, true);
    await page.api.handleSaveToWorkspace(true);
    assert.equal(page.fetchCalls.some(call => call.url.includes('/save')), false);
});

test('a late failure cannot show an error over the newer dataset', async () => {
    const page = await editor(robots());
    const old = deferred();
    page.context.fetch = url => url.includes('name=old') ? old.promise : loadAnswer(file('new', 'rbt, new'));
    const pending = page.api.hostAdapter.loadDataset('old');
    await page.api.hostAdapter.loadDataset('new');
    old.resolve({ ok: false, status: 404, text: async () => 'Missing' });
    await pending;
    assert.equal(page.elements.get('load-error').hidden, true);
    assert.equal(page.byName('new').tags, 'rbt, new');
});
