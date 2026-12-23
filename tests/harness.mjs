// Loads tagpilot.html's inline scripts into a vm with small DOM mocks. Not a test file.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import vm from 'node:vm';

export const ORIGIN = 'https://pilot.test';

export function makeElement(id) {
    const children = new Map();
    const element = {
        id, value: '', style: {}, hidden: false, disabled: false, innerHTML: '', textContent: '',
        options: [], selectedOptions: [{ textContent: '' }], dataset: {}, children: [],
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        listeners: {}, addEventListener(name, fn) { (element.listeners[name] ||= []).push(fn); }, closest: () => null, setAttribute() {}, removeAttribute() {}, focus() {}, remove() { element.removed = true; },
        appendChild(child) { element.children.push(child); if (child && 'onload' in child && child.rel) child.onload(); },
        append() {},
        querySelector(selector) {
            if (!children.has(selector)) children.set(selector, makeElement(`${id}-${selector}`));
            return children.get(selector);
        },
        querySelectorAll: () => [],
    };
    return element;
}

export async function readHtml() {
    return readFile(new URL('../tagpilot.html', import.meta.url), 'utf8');
}

export async function loadTagPilot({
    selectedModel = 'openai', initialStore = {}, fetchHandler, protocol = 'file:', search = '',
    parentOrigin = ORIGIN, parent = true, manualTimers = false, isSecureContext, locks, indexedDB,
} = {}) {
    const html = await readHtml();
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1])
        .filter(source => source.includes('createTagPilotDraftStore') || source.includes('let dataset = []'));
    assert.equal(scripts.length, 2, 'draft store and app scripts should exist');

    const elements = new Map();
    const getElement = (id) => {
        if (!elements.has(id)) elements.set(id, makeElement(id));
        return elements.get(id);
    };
    const fetchCalls = [], posted = [], timers = [], windowListeners = {}, hostParts = [];
    const cropperInstances = [], croppedCanvasRequests = [], resizeCallbacks = [], body = { height: 640 };
    const clock = { now: 1000 };
    const localStore = new Map(Object.entries({ selectedModel, ...initialStore }));
    const parentWindow = {
        postMessage: (message, target) => posted.push({ message, target }),
        location: { origin: parentOrigin },
        document: { documentElement: { getAttribute: () => 'light' } },
    };
    const defaultFetch = async (url) => ({
        ok: true, status: 200,
        async json() {
            if (url.includes('/responses')) return { output: [{ type: 'message', content: [{ type: 'output_text', text: 'alpha beta gamma delta epsilon zeta eta' }] }] };
            if (url.includes('generativelanguage.googleapis.com')) return { candidates: [{ content: { parts: [{ text: 'alpha, beta, gamma' }] } }] };
            if (url.includes('api.anthropic.com')) return { content: [{ type: 'text', text: 'alpha, beta, gamma' }] };
            return { choices: [{ message: { content: 'alpha beta gamma delta epsilon zeta eta' } }] };
        },
    });
    const location = { protocol, search, origin: ORIGIN, href: `${protocol}//x/${search}` };
    const documentElement = { classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute() {}, getAttribute: () => 'light' };

    const context = {
        console, URLSearchParams, AbortController, Blob, atob, btoa, TextDecoder, Uint8Array, JSON, Promise, structuredClone, indexedDB,
        setTimeout: (callback, ms) => {
            if (manualTimers) { timers.push({ callback, ms }); return timers.length; }
            callback();
            return 0;
        },
        clearTimeout(id) { if (manualTimers && timers[id - 1]) timers[id - 1].cancelled = true; },
        Date: { now: () => clock.now },
        FileReader: class { readAsDataURL() { this.result = 'data:image/png;base64,AAAA'; this.onload(); } },
        Cropper: class {
            constructor(image, options) { this.image = image; this.options = options; cropperInstances.push(this); }
            getData() { return { width: 400, height: 300 }; }
            getCroppedCanvas(options = {}) { croppedCanvasRequests.push(options); return { toBlob(callback) { callback({ type: 'image/png' }); } }; }
            destroy() {}
        },
        File: class { constructor(parts, name, options = {}) { this.parts = parts; this.name = name; this.type = options.type || ''; } },
        FormData: class {
            constructor() { this.entries = []; }
            append(name, value, filename) { this.entries.push({ name, value, filename }); }
            get(name) { return this.entries.find(entry => entry.name === name)?.value; }
        },
        JSZip: class { file() {} async generateAsync() { return 'zip'; } },
        Option: class { constructor(text, value) { this.textContent = text; this.value = value; } },
        MutationObserver: class { observe() {} },
        ResizeObserver: class { constructor(callback) { resizeCallbacks.push(callback); } observe() {} },
        document: {
            getElementById: getElement,
            createElement: (tag) => Object.assign(makeElement(tag), tag === 'link' ? { rel: '' } : {}),
            addEventListener() {},
            documentElement,
            body: { getBoundingClientRect: () => ({ height: body.height }) },
            head: makeElement('head'),
            querySelector(selector) {
                if (selector === 'input[name="tag-mode"]:checked') return { value: 'overwrite' };
                if (selector === 'input[name="caption-mode"]:checked') return { value: 'overwrite' };
                if (selector.startsWith('[data-key')) return makeElement(selector);
                return null;
            },
            querySelectorAll(selector) {
                if (selector !== '[data-host-only]') return [];
                const part = makeElement('host-part');
                hostParts.push(part);
                return [part];
            },
        },
        localStorage: {
            getItem: (key) => localStore.get(key) ?? null,
            setItem: (key, value) => localStore.set(key, value),
            removeItem: (key) => localStore.delete(key),
        },
        location, navigator: { locks },
        fetch: async (url, options = {}) => {
            fetchCalls.push({ url, ...options });
            return (fetchHandler || defaultFetch)(url, options);
        },
        confirm: () => true,
        URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    };
    context.window = {
        isSecureContext, location, parent: parent ? parentWindow : null,
        addEventListener: (name, fn) => { (windowListeners[name] ||= []).push(fn); },
        scrollTo() {}, scrollY: 0, postMessage() {},
    };
    if (!parent) context.window.parent = context.window;

    vm.createContext(context);
    for (const source of scripts) vm.runInContext(source, context);
    vm.runInContext(`globalThis.__tagpilotTest = {
        started: tagpilotStarted, hostAdapter, isValidDatasetName,
        openSettings, updateSettingsFields, render, saveSettings, generateTags, getTagModel, getCaptionModel,
        openCrop, saveCrop, applyVllmModelPreset, getTextProviderIds, autotagSingle, captionSingle,
        showPreview, cropPreviewImage, startBatchTagging, startBatchCaptioning, handleSaveToWorkspace,
        stopBatch: stopBatchProcessing, parseTags, formatTags, mergeTags, withTriggerWord, withoutTriggerWord,
        isBlankOrTriggerOnly, visibleItems, setCaptionFilter, setTriggerFirst, undoTriggerFirst, bulkEdit, selectAllVisible, setSelected,
        setBusy(value) { batchBusy = value; },
        setDataset(value) { dataset = value; ensureDatasetItemIds(); },
        getDataset() { return dataset; },
        setName(value) { datasetNameInput.value = value; },
        getTrigger() { return currentTriggerWord; },
    };`, context);
    const api = context.__tagpilotTest;
    await api.started;
    if (isSecureContext === undefined) getElement('draft-without').onclick();
    // Give API keys to the providers that need them.
    for (const model of ['gemini', 'grok', 'openai', 'claude', 'vllm', 'wd14']) {
        if (elements.has(`api-key-${model}`)) elements.get(`api-key-${model}`).value = initialStore[`${model}ApiKey`] || 'test-key';
    }
    if (localStore.get('vllmEndpoint') === undefined) localStore.set('vllmEndpoint', 'https://pod-8000.proxy.runpod.net/v1/chat/completions');
    return {
        context, api, elements, fetchCalls, localStore, cropperInstances, croppedCanvasRequests,
        posted, timers, clock, body, resizeCallbacks, hostParts, windowListeners, parentWindow, parent: parentWindow,
        // Sends one message to the page as the browser would.
        send(data, extra = {}) {
            const event = { origin: ORIGIN, source: parentWindow, data, ...extra };
            windowListeners.message?.forEach(fn => fn(event));
        },
    };
}

// A small in-memory IndexedDB for the draft store. Pass the same one to a second loadTagPilot to reload the page.
export function fakeIndexedDB() {
    const databases = new Map();
    const request = result => { const r = {}; setImmediate(() => { r.result = result; r.onsuccess?.(); }); return r; };
    const database = data => {
        const store = name => { if (!data.has(name)) data.set(name, new Map()); return data.get(name); };
        return {
            createObjectStore: name => store(name),
            transaction() {
                const transaction = { objectStore: name => ({
                    get: key => request(name === 'draft' && store(name).has(key) ? structuredClone(store(name).get(key)) : store(name).get(key)),
                    put: (value, key) => { store(name).set(key, value); return request(key); },
                    delete: key => { store(name).delete(key); return request(undefined); },
                    clear: () => { store(name).clear(); return request(undefined); },
                }) };
                setImmediate(() => transaction.oncomplete?.());
                return transaction;
            },
        };
    };
    return {
        databases,
        open(name) {
            const r = {};
            const fresh = !databases.has(name);
            if (fresh) databases.set(name, new Map());
            setImmediate(() => { r.result = database(databases.get(name)); if (fresh) r.onupgradeneeded?.(); r.onsuccess?.(); });
            return r;
        },
    };
}

export const freeLocks = { request: async (name, options, callback) => callback({}) };

export function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
}

export const hostFetch = (extra = () => null) => async (url, options) => {
    if (url === 'lora-pilot.json') return { ok: true, status: 200, async json() { return { host: 'lora-pilot', version: 1 }; } };
    const result = extra(url, options);
    if (result) return result;
    return { ok: true, status: 200, async json() { return { files: [] }; } };
};
