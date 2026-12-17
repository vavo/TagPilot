import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTagPilot, hostFetch, readHtml, ORIGIN } from './harness.mjs';

const apiCalls = (calls) => calls.filter(call => String(call.url).includes('/api/'));
const goodJson = { host: 'lora-pilot', version: 1 };
const withInfo = (response) => async (url) => url === 'lora-pilot.json' ? response() : { ok: true, status: 200, async json() { return { files: [] }; } };

test('file: protocol makes no request and hides host controls', async () => {
    const page = await loadTagPilot({ protocol: 'file:', search: '?embed=1&dataset=x' });
    assert.equal(page.fetchCalls.length, 0);
    assert.equal(page.api.hostAdapter.active, false);
    assert.equal(page.api.hostAdapter.embed, false);
    assert.ok(page.hostParts.every(part => part.removed), 'host controls removed');
    assert.equal(page.api.getTextProviderIds().includes('local'), false);
});

test('http with a 404 lora-pilot.json is standalone and never calls /api/', async () => {
    const page = await loadTagPilot({ protocol: 'http:', search: '?dataset=x&embed=1',
        fetchHandler: async () => ({ ok: false, status: 404, async json() { return {}; } }) });
    assert.deepEqual(page.fetchCalls.map(call => call.url), ['lora-pilot.json']);
    assert.equal(page.fetchCalls[0].cache, 'no-store');
    assert.equal(apiCalls(page.fetchCalls).length, 0);
    assert.equal(page.api.hostAdapter.active, false);
    assert.ok(page.hostParts.every(part => part.removed));
    page.api.setDataset([{ file: { name: 'a.png', type: 'image/png' }, tags: 'x', type: 'tags' }]);
    await page.api.handleSaveToWorkspace();
    assert.equal(apiCalls(page.fetchCalls).length, 0, 'save does not call the API in standalone mode');
});

test('a saved local caption model in standalone mode never calls /api/', async () => {
    const page = await loadTagPilot({ protocol: 'http:', initialStore: { tagModel: 'local', captionModel: 'local' },
        fetchHandler: async () => ({ ok: false, status: 404, async json() { return {}; } }) });
    await assert.rejects(page.api.generateTags({ name: 'a.png', type: 'image/png' }, 10, 'local'));
    assert.equal(apiCalls(page.fetchCalls).length, 0);
});

test('host detection falls back to standalone for bad JSON, a timeout and a wrong host value', async () => {
    const cases = {
        'bad JSON': withInfo(() => ({ ok: true, status: 200, async json() { throw new SyntaxError('bad'); } })),
        'wrong host': withInfo(() => ({ ok: true, status: 200, async json() { return { host: 'other', version: 1 }; } })),
        'wrong version': withInfo(() => ({ ok: true, status: 200, async json() { return { host: 'lora-pilot', version: 2 }; } })),
        'network error': async () => { throw new TypeError('Failed to fetch'); },
    };
    for (const [name, fetchHandler] of Object.entries(cases)) {
        const page = await loadTagPilot({ protocol: 'https:', fetchHandler });
        assert.equal(page.api.hostAdapter.active, false, name);
        assert.equal(apiCalls(page.fetchCalls).length, 0, name);
    }
    // A hanging request ends with the 3 s abort: the mock rejects when the signal fires.
    let signal;
    const page = await loadTagPilot({ protocol: 'https:',
        fetchHandler: (url, options) => { signal = options.signal; return new Promise((_, reject) => { if (signal.aborted) reject(new Error('aborted')); signal.addEventListener('abort', () => reject(new Error('aborted'))); }); } });
    assert.equal(signal.aborted, true);
    assert.equal(page.api.hostAdapter.active, false);
});

test('a valid lora-pilot.json turns host mode on', async () => {
    const page = await loadTagPilot({ protocol: 'https:', fetchHandler: hostFetch() });
    assert.equal(page.api.hostAdapter.active, true);
    assert.equal(page.api.hostAdapter.embed, false, 'embed needs ?embed=1');
    assert.equal(page.api.getTextProviderIds().includes('local'), true);
    assert.equal(page.hostParts.some(part => part.removed), false);
});

test('embed needs ?embed=1, a parent window and a same-origin parent', async () => {
    const make = (opts) => loadTagPilot({ protocol: 'https:', fetchHandler: hostFetch(), ...opts });
    assert.equal((await make({ search: '?embed=1' })).api.hostAdapter.embed, true);
    assert.equal((await make({ search: '' })).api.hostAdapter.embed, false);
    assert.equal((await make({ search: '?embed=1', parent: false })).api.hostAdapter.embed, false);
    assert.equal((await make({ search: '?embed=1', parentOrigin: 'https://evil.test' })).api.hostAdapter.embed, false);
});

test('embed sends one tagpilot:ready to the page origin', async () => {
    const page = await loadTagPilot({ protocol: 'https:', search: '?embed=1', fetchHandler: hostFetch() });
    const ready = page.posted.filter(item => item.message.type === 'tagpilot:ready');
    assert.equal(ready.length, 1);
    assert.deepEqual({ ...ready[0].message }, { type: 'tagpilot:ready', version: 1 });
    assert.equal(ready[0].target, ORIGIN);
});

async function embedPage(extra = {}) {
    const page = await loadTagPilot({ protocol: 'https:', search: '?embed=1', ...extra,
        fetchHandler: hostFetch(extra.apiHandler) });
    page.loads = () => page.fetchCalls.filter(call => String(call.url).startsWith('/api/tagpilot/load'));
    return page;
}

test('plain HTTP starts captioning without a draft prompt', async () => {
    const page = await embedPage({ protocol: 'http:', isSecureContext: false,
        apiHandler: () => ({ ok: true, json: async () => ({ text: 'an orange robot' }) }) });
    assert.equal(page.elements.get('draft-without').hidden, true);
    assert.match(page.elements.get('draft-status').textContent, /recovery is off/i);
    page.api.setDataset([{ file: { name: 'robot.png', type: 'image/png' }, tags: '', type: 'caption' }]);
    await page.api.startBatchCaptioning();
    assert.equal(page.api.getDataset()[0].tags, 'an orange robot');
});

test('HTTP localhost still warns when another tab owns the draft', async () => {
    const locks = { request: async (name, options, callback) => callback(null) };
    const page = await embedPage({ protocol: 'http:', isSecureContext: true, locks });
    assert.match(page.elements.get('draft-status').textContent, /Another TagPilot tab/);
    assert.equal(page.elements.get('draft-without').hidden, false);
});

test('tagpilot:open with a good dataset loads it from the API', async () => {
    const page = await embedPage();
    page.send({ type: 'tagpilot:open', dataset: 'portraits', trigger: 'ohwx', captioner: 'claude' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(page.loads().map(call => call.url), ['/api/tagpilot/load?name=portraits&limit=0']);
    assert.equal(page.api.getTrigger(), 'ohwx');
    assert.equal(page.api.getCaptionModel(), 'claude');
});

test('messages with a wrong origin, wrong source, unknown type or too much data are ignored', async () => {
    const page = await embedPage();
    const open = { type: 'tagpilot:open', dataset: 'portraits' };
    page.send(open, { origin: 'https://evil.test' });
    page.send(open, { source: {} });
    page.send({ type: 'tagpilot:unknown', dataset: 'portraits' });
    page.send({ dataset: 'portraits' });
    page.send('tagpilot:open');
    page.send(null);
    page.send({ ...open, trigger: 'x'.repeat(4100) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.loads().length, 0);
});

test('tagpilot:open ignores bad dataset names', async () => {
    const page = await embedPage();
    for (const dataset of ['../x', 'a/b', 'a\\b', '', '.', '..', 'x'.repeat(201), 'a\nb', 5, null, undefined, ['a']]) {
        page.send({ type: 'tagpilot:open', dataset });
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.loads().length, 0);
    page.send({ type: 'tagpilot:open', dataset: 'x'.repeat(200) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.loads().length, 1, 'a 200 char name is valid');
});

test('tagpilot:open ignores an unknown captioner and keeps the default', async () => {
    const page = await embedPage();
    const before = page.api.getCaptionModel();
    page.send({ type: 'tagpilot:open', dataset: 'portraits', captioner: 'deepdanbooru' });
    page.send({ type: 'tagpilot:open', dataset: 'portraits', captioner: 'nope' });
    page.send({ type: 'tagpilot:open', dataset: 'portraits', captioner: 5 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.api.getCaptionModel(), before);
});

test('a 404 dataset load shows an error inside TagPilot', async () => {
    const page = await embedPage({ apiHandler: (url) => url.startsWith('/api/tagpilot/load')
        ? { ok: false, status: 404, async text() { return JSON.stringify({ error: 'Dataset not found' }); } } : null });
    page.send({ type: 'tagpilot:open', dataset: 'missing' });
    await new Promise(resolve => setImmediate(resolve));
    const box = page.elements.get('load-error');
    assert.equal(box.hidden, false);
    assert.match(box.textContent, /Dataset not found/);
    assert.match(box.textContent, /missing/);
});

test('progress and done messages carry the contract fields', async () => {
    const page = await embedPage();
    page.api.setName('portraits');
    page.api.setDataset([1, 2, 3].map(n => ({ file: { name: `${n}.png`, type: 'image/png' }, tags: '', type: 'tags' })));
    page.posted.length = 0;
    page.parent.postMessage = (message, target) => page.posted.push({ message, target });
    await page.api.startBatchCaptioning();
    const sent = page.posted.map(item => item.message);
    const progress = sent.filter(message => message.type === 'tagpilot:progress');
    const done = sent.filter(message => message.type === 'tagpilot:done');
    assert.ok(progress.length >= 1);
    progress.forEach(message => {
        assert.deepEqual(Object.keys(message).sort(), ['dataset', 'done', 'failed', 'state', 'total', 'type']);
        assert.equal(message.dataset, 'portraits');
        assert.equal(message.state, 'running');
        for (const key of ['done', 'total', 'failed']) assert.ok(Number.isInteger(message[key]) && message[key] >= 0);
    });
    assert.equal(done.length, 1);
    assert.deepEqual({ ...done[0] }, { type: 'tagpilot:done', dataset: 'portraits', done: 0, total: 3, failed: 1, state: 'failed' });
    assert.equal(sent.at(-1).type, 'tagpilot:done');
    assert.ok(page.posted.every(item => item.target === ORIGIN), 'targetOrigin is location.origin, never *');
});

test('done state is succeeded, failed or stopped', async () => {
    const answer = { ok: true, status: 200, async json() { return { output: [{ type: 'message', content: [{ type: 'output_text', text: 'alpha, beta' }] }] }; } };
    const page = await embedPage({ apiHandler: (url) => url.includes('/responses') ? answer : null });
    page.elements.get('api-key-openai').value = 'k';
    page.api.saveSettings();
    page.api.setName('d');
    const make = n => Array.from({ length: n }, (_, i) => ({ file: { name: `${i}.png`, type: 'image/png' }, tags: '', type: 'tags' }));
    const done = () => page.posted.map(item => item.message).filter(message => message.type === 'tagpilot:done');

    page.api.setDataset(make(2));
    await page.api.startBatchTagging();
    assert.deepEqual({ ...done().at(-1) }, { type: 'tagpilot:done', dataset: 'd', done: 2, total: 2, failed: 0, state: 'succeeded' });

    // A failed image pauses the batch. Keep the successful count.
    let requests = 0;
    const failing = await embedPage({ apiHandler: (url) => {
        if (!url.includes('/responses')) return null;
        return ++requests === 1 ? answer : { ok: false, status: 500, async json() { return { error: { message: 'boom' } }; } };
    } });
    failing.elements.get('api-key-openai').value = 'k';
    failing.api.saveSettings();
    failing.api.setName('d');
    failing.api.setDataset(make(3));
    await failing.api.startBatchTagging();
    const last = failing.posted.map(item => item.message).filter(message => message.type === 'tagpilot:done').at(-1);
    assert.deepEqual({ ...last }, { type: 'tagpilot:done', dataset: 'd', done: 1, total: 3, failed: 1, state: 'failed' });

    // User stop during the first image: the batch ends early as stopped.
    const stopper = await embedPage({ apiHandler: (url) => {
        if (!url.includes('/responses')) return null;
        stopper.api.stopBatch();
        return answer;
    } });
    stopper.elements.get('api-key-openai').value = 'k';
    stopper.api.saveSettings();
    stopper.api.setName('d');
    stopper.api.setDataset(make(3));
    await stopper.api.startBatchTagging();
    const stopped = stopper.posted.map(item => item.message).filter(message => message.type === 'tagpilot:done').at(-1);
    assert.deepEqual({ ...stopped }, { type: 'tagpilot:done', dataset: 'd', done: 1, total: 3, failed: 0, state: 'stopped' });
});

test('progress is throttled to 250 ms and the last value is sent', async () => {
    const page = await embedPage({ manualTimers: true });
    const adapter = page.api.hostAdapter;
    page.posted.length = 0;
    adapter.progress(0, 10, 0);
    adapter.progress(1, 10, 0);
    adapter.progress(2, 10, 0);
    let sent = page.posted.map(item => item.message).filter(message => message.type === 'tagpilot:progress');
    assert.equal(sent.length, 1, 'only the first goes out at once');
    page.clock.now += 100;
    adapter.progress(3, 10, 0);
    assert.equal(page.posted.length, 1);
    const timer = page.timers.filter(item => !item.cancelled).at(-1);
    assert.ok(timer.ms <= 250 && timer.ms > 0);
    page.clock.now += 200;
    timer.callback();
    sent = page.posted.map(item => item.message).filter(message => message.type === 'tagpilot:progress');
    assert.equal(sent.length, 2);
    assert.equal(sent[1].done, 3, 'the last value follows');
});

test('the train handoff goes to the parent with targetOrigin = location.origin', async () => {
    const page = await embedPage({ apiHandler: (url) => url.startsWith('/api/tagpilot/save')
        ? { ok: true, status: 200, async json() { return { name: 'portraits' }; } } : null });
    page.api.setName('portraits');
    page.api.setDataset([{ file: { name: 'a.png', type: 'image/png' }, tags: 'caption', type: 'caption' }]);
    page.posted.length = 0;
    await page.api.handleSaveToWorkspace(true);
    assert.deepEqual(page.posted.map(item => [item.message, item.target]).map(([m, t]) => [{ ...m }, t]),
        [[{ type: 'tagpilot:train', dataset: 'portraits' }, ORIGIN]]);
});

test('the full page in a ControlPilot frame keeps the train button for a loaded dataset', async () => {
    // The sidebar link loads /tagpilot/ without embed=1 when no dataset is pending.
    const page = await loadTagPilot({ protocol: 'https:', search: '', fetchHandler: hostFetch((url) => {
        if (url.startsWith('/api/tagpilot/load')) return { ok: true, status: 200, async json() {
            return { files: [{ name: 'a.png', mime: 'image/png', b64: 'AAAA' }, { name: 'a.txt', b64: btoa('a caption') }] }; } };
        if (url.startsWith('/api/tagpilot/save')) return { ok: true, status: 200, async json() { return { name: 'portraits' }; } };
        return null;
    }) });
    assert.equal(page.api.hostAdapter.embed, false);
    const button = page.elements.get('save-training-button');
    assert.equal(button.hidden, false, 'the button shows in the full page too');
    assert.equal(button.listeners.click.length, 1, 'wired once');
    await page.api.hostAdapter.loadDataset('portraits');
    assert.equal(page.api.getDataset().length, 1);
    page.api.setName('portraits');
    page.posted.length = 0;
    await button.listeners.click[0]();
    assert.ok(page.fetchCalls.some(call => String(call.url).startsWith('/api/tagpilot/save?name=portraits')));
    assert.deepEqual(page.posted.map(item => [{ ...item.message }, item.target]),
        [[{ type: 'tagpilot:train', dataset: 'portraits' }, ORIGIN]]);
});

test('the guided training button stays hidden without a same-origin parent, and standalone removes it', async () => {
    const top = await loadTagPilot({ protocol: 'https:', parent: false, fetchHandler: hostFetch() });
    assert.equal(top.api.hostAdapter.active, true);
    assert.equal(top.elements.get('save-training-button').hidden, true, 'no parent page to hand off to');
    const foreign = await loadTagPilot({ protocol: 'https:', parentOrigin: 'https://evil.test', fetchHandler: hostFetch() });
    assert.equal(foreign.elements.get('save-training-button').hidden, true, 'a foreign parent gets no handoff');
    const standalone = await loadTagPilot({ protocol: 'http:',
        fetchHandler: async () => ({ ok: false, status: 404, async json() { return {}; } }) });
    assert.equal(standalone.elements.get('save-training-button').hidden, true);
    assert.ok(standalone.hostParts.every(part => part.removed));
    standalone.api.setDataset([{ file: { name: 'a.png', type: 'image/png' }, tags: 'x', type: 'caption' }]);
    await standalone.elements.get('save-training-button').listeners.click[0]();
    assert.equal(apiCalls(standalone.fetchCalls).length, 0, 'standalone never calls /api/');
    assert.equal(standalone.posted.length, 0);
});

test('tagpilot.html has no local file references and no wildcard targetOrigin', async () => {
    const html = await readHtml();
    assert.equal((html.match(/styles\.css|draft\.js|icons\//g) || []).length, 0);
    assert.doesNotMatch(html, /postMessage\([^)]*['"]\*['"]\s*\)/);
    const refs = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map(match => match[1]);
    refs.forEach(ref => assert.match(ref, /^https:\/\/cdnjs\.cloudflare\.com\//, `external only: ${ref}`));
});

test('a stalled LoRA Pilot load ends as an error, not a stuck loader', async () => {
    const html = await readHtml();
    assert.match(html, /await fetchWithTimeout\(`\/api\/tagpilot\/load/);
    assert.match(html, /await fetchWithTimeout\(`\/api\/tagpilot\/save/);
    assert.match(html, /await fetchWithTimeout\('\/api\/tagpilot\/generate'/);
    assert.equal((html.match(/fetch\([`'"]\/api\//g) || []).length, 0, 'no /api/ call without a time limit');
});

test('a load answer without a files list shows an error', async () => {
    const page = await embedPage({ apiHandler: (url) => url.startsWith('/api/tagpilot/load')
        ? { ok: true, status: 200, async json() { return { name: 'partial' }; } } : null });
    page.send({ type: 'tagpilot:open', dataset: 'partial' });
    await new Promise(resolve => setImmediate(resolve));
    const box = page.elements.get('load-error');
    assert.equal(box.hidden, false);
    assert.match(box.textContent, /incomplete dataset answer/);
});

test('an invalid dataset name is sent as an empty string in progress and done', async () => {
    const page = await embedPage();
    page.api.setName('x'.repeat(201));
    page.api.setDataset([{ file: { name: '1.png', type: 'image/png' }, tags: '', type: 'tags' }]);
    page.posted.length = 0;
    page.parent.postMessage = (message, target) => page.posted.push({ message, target });
    await page.api.startBatchCaptioning();
    const sent = page.posted.map(item => item.message).filter(message => message.type.startsWith('tagpilot:'));
    assert.ok(sent.length >= 2);
    assert.ok(sent.every(message => message.dataset === ''));
});

test('a partial response never becomes a savable dataset', async () => {
    const page = await embedPage({ apiHandler: () => ({ ok: true, json: async () => ({
        files: [{ name: 'one.png', b64: 'AAAA' }], total: 3, returned: 1, offset: 0,
    }) }) });
    await page.api.hostAdapter.loadDataset('partial');
    assert.equal(page.api.getDataset().length, 0);
    assert.match(page.elements.get('load-error').textContent, /incomplete/);
    await page.api.handleSaveToWorkspace();
    assert.equal(page.fetchCalls.some(call => call.url.includes('/save')), false);
});

test('saving settings updates the embedded captioner and disclosure immediately', async () => {
    const page = await embedPage();
    await page.api.hostAdapter.loadDataset('portraits');
    page.api.setDataset([{file: {name: 'one.png'}, tags: ''}]);
    page.elements.get('caption-default-model').value = 'gemini';
    page.api.saveSettings();
    assert.equal(page.elements.get('embed-captioner').value, 'gemini');
    assert.match(page.elements.get('embed-intro-note').textContent, /goes to that service/);
});
