// Log storage: IndexedDB (per-origin, disposable) with an in-memory fallback.
// Keep legacy records unopened until the privacy issues in TD-006 are resolved.
export const LOG_STORAGE_ENABLED = false;

const DB_NAME = 'STStylePack';
const DB_VERSION = 1;
const STORE_RUNS = 'runs';
const STORE_EVENTS = 'events';
const STORE_SNAPSHOTS = 'snapshots';

let dbPromise = null;
const memory = { runs: [], events: [], snapshots: [], seq: 0, degraded: false };

function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
        if (typeof indexedDB === 'undefined') { memory.degraded = true; resolve(null); return; }
        let req;
        try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch { memory.degraded = true; resolve(null); return; }
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_RUNS)) {
                const store = db.createObjectStore(STORE_RUNS, { keyPath: 'traceId' });
                store.createIndex('startedAt', 'startedAt');
                store.createIndex('kind', 'kind');
            }
            if (!db.objectStoreNames.contains(STORE_EVENTS)) {
                const store = db.createObjectStore(STORE_EVENTS, { keyPath: 'id', autoIncrement: true });
                store.createIndex('traceId', 'traceId');
                store.createIndex('ts', 'ts');
            }
            if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
                db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'hash' });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => { memory.degraded = true; resolve(null); };
        req.onblocked = () => { memory.degraded = true; resolve(null); };
    });
    return dbPromise;
}

function tx(db, store, mode, fn) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(store, mode);
        const os = transaction.objectStore(store);
        let result;
        try { result = fn(os); } catch (e) { reject(e); return; }
        transaction.oncomplete = () => resolve(result?.result ?? result);
        transaction.onerror = () => reject(transaction.error);
    });
}

export async function putRun(run) {
    if (!LOG_STORAGE_ENABLED) return;
    const db = await openDb();
    if (!db) { memory.runs.push(run); return; }
    await tx(db, STORE_RUNS, 'readwrite', (os) => os.put(run));
}

export async function addEvent(event) {
    if (!LOG_STORAGE_ENABLED) return;
    const db = await openDb();
    if (!db) { memory.events.push({ id: ++memory.seq, ...event }); return; }
    await tx(db, STORE_EVENTS, 'readwrite', (os) => os.add(event));
}

export async function putSnapshot(snapshot) {
    if (!LOG_STORAGE_ENABLED) return;
    const db = await openDb();
    if (!db) { memory.snapshots.push(snapshot); return; }
    await tx(db, STORE_SNAPSHOTS, 'readwrite', (os) => os.put(snapshot));
}

function getAll(store) {
    return new Promise((resolve, reject) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result ?? []);
        req.onerror = () => reject(req.error);
    });
}

export async function listRuns(limit = 30) {
    if (!LOG_STORAGE_ENABLED) return [];
    const db = await openDb();
    if (!db) return memory.runs.slice(-limit).reverse();
    const all = await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_RUNS, 'readonly');
        const os = transaction.objectStore(STORE_RUNS);
        const req = os.getAll();
        req.onsuccess = () => resolve(req.result ?? []);
        req.onerror = () => reject(req.error);
    });
    return all.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).slice(0, limit);
}

export async function listEvents(traceId = null, limit = 200) {
    if (!LOG_STORAGE_ENABLED) return [];
    const db = await openDb();
    if (!db) {
        const rows = traceId ? memory.events.filter((e) => e.traceId === traceId) : memory.events;
        return rows.slice(-limit).reverse();
    }
    const all = await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_EVENTS, 'readonly');
        const os = transaction.objectStore(STORE_EVENTS);
        const req = os.getAll();
        req.onsuccess = () => resolve(req.result ?? []);
        req.onerror = () => reject(req.error);
    });
    const rows = traceId ? all.filter((e) => e.traceId === traceId) : all;
    return rows.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)).slice(0, limit);
}

export async function clearAll() {
    if (!LOG_STORAGE_ENABLED) return;
    const db = await openDb();
    if (!db) { memory.runs = []; memory.events = []; memory.snapshots = []; return; }
    for (const store of [STORE_RUNS, STORE_EVENTS, STORE_SNAPSHOTS]) {
        await tx(db, store, 'readwrite', (os) => os.clear());
    }
}

export async function counts() {
    if (!LOG_STORAGE_ENABLED) return { disabled: true };
    const db = await openDb();
    if (!db) return { degraded: true, runs: memory.runs.length, events: memory.events.length, snapshots: memory.snapshots.length };
    const [runs, events] = await Promise.all([
        new Promise((resolve) => { const t = db.transaction(STORE_RUNS, 'readonly'); const req = t.objectStore(STORE_RUNS).count(); req.onsuccess = () => resolve(req.result); req.onerror = () => resolve(-1); }),
        new Promise((resolve) => { const t = db.transaction(STORE_EVENTS, 'readonly'); const req = t.objectStore(STORE_EVENTS).count(); req.onsuccess = () => resolve(req.result); req.onerror = () => resolve(-1); }),
    ]);
    return { degraded: false, runs, events, snapshots: -1 };
}

export async function exportAll() {
    if (!LOG_STORAGE_ENABLED) throw new Error('运行日志导出暂时停用');
    const [runs, events] = await Promise.all([listRuns(1000), listEvents(null, 5000)]);
    const SENSITIVE = ['text', 'locator', 'excerpt', 'content', 'prompt', 'chat', 'reason'];
    const scrub = (value) => {
        if (Array.isArray(value)) return value.map(scrub);
        if (!value || typeof value !== 'object') return value;
        const out = {};
        for (const [k, val] of Object.entries(value)) {
            if (SENSITIVE.includes(k)) { out[k] = '[redacted]'; continue; }
            out[k] = scrub(val);
        }
        return out;
    };
    return { format: 'st-stylepack-logs', exportedAt: new Date().toISOString(), degraded: memory.degraded, runs: scrub(runs), events: scrub(events) };
}

