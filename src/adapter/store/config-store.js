// Config + pack index + active selection + orphans, persisted in the plugin's own state file.
// The state is confirmed disk data. Only standalone setting changes can stay pending.
import { loadState, commitState, restoreBackup, migrateLegacy, defaultState, peekState } from './state-store.js';
import { getLegacyNamespace } from './pack-store.js';

export const CONFIG_VERSION = 1;

export const DEFAULT_CONFIG = Object.freeze({
    configVersion: CONFIG_VERSION,
    general: { activePackId: null },
    io: {
        importOnIdConflict: 'ask',
        autoFixMirrors: true,
        exportProfile: 'share',
        shareIncludeSampleText: true,
        maxBundleMB: 50,
    },
    log: { enabled: true, level: 'INFO', recordStack: true, recordTiming: true, redact: true },
});

const ENUMS = {
    'io.importOnIdConflict': ['ask', 'overwrite'],
    'io.exportProfile': ['share', 'migrate', 'full-backup'],
    'log.level': ['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'],
};

export const STATUS = Object.freeze({
    IDLE: 'idle', SAVING: 'saving', SAVED: 'saved', ERROR: 'error', CONFLICT: 'conflict', STALE: 'stale', RECOVERED: 'recovered',
});

const runtime = {
    ready: false,
    state: defaultState(),
    baseRevision: 0,
    source: 'empty',
    recovered: false,
    corrupt: false,
    stale: false,
    uncertain: false,
    status: STATUS.IDLE,
    lastError: null,
    conflict: null,
    lastSavedAt: null,
    pendingConfig: new Map(),
    editSequence: 0,
    queue: Promise.resolve(),
    listeners: new Set(),
};

const clone = (v) => JSON.parse(JSON.stringify(v));

function emit() {
    for (const fn of runtime.listeners) {
        try { fn(status()); } catch { /* ignore */ }
    }
}

export function onStatus(fn) { runtime.listeners.add(fn); return () => runtime.listeners.delete(fn); }

export function status() {
    return {
        ready: runtime.ready,
        status: runtime.status,
        baseRevision: runtime.baseRevision,
        source: runtime.source,
        recovered: runtime.recovered,
        corrupt: runtime.corrupt,
        stale: runtime.stale,
        uncertain: runtime.uncertain,
        lastError: runtime.lastError,
        conflict: runtime.conflict,
        lastSavedAt: runtime.lastSavedAt,
        pending: { fields: [...runtime.pendingConfig.keys()], packs: false, active: false },
    };
}

function getPath(obj, path) { return path.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), obj); }
function setPath(obj, path, value) {
    const parts = path.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
        cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
}

export function normalizeConfig(raw) {
    const issues = [];
    const out = clone(DEFAULT_CONFIG);
    const source = raw && typeof raw === 'object' ? raw : {};
    for (const key of Object.keys(DEFAULT_CONFIG)) {
        if (key === 'configVersion') continue;
        if (source[key] && typeof source[key] === 'object') {
            for (const sub of Object.keys(DEFAULT_CONFIG[key])) {
                if (sub in source[key]) out[key][sub] = source[key][sub];
            }
        }
    }
    for (const [path, allowed] of Object.entries(ENUMS)) {
        if (!allowed.includes(getPath(out, path))) {
            issues.push({ code: 'SP-E801', path, message: `配置 ${path}=${getPath(out, path)} 非法，已回落默认` });
            setPath(out, path, getPath(DEFAULT_CONFIG, path));
        }
    }
    if (!Number.isFinite(out.io.maxBundleMB) || out.io.maxBundleMB < 1 || out.io.maxBundleMB > 200) {
        issues.push({ code: 'SP-E801', path: 'io.maxBundleMB', message: 'io.maxBundleMB 越界，已回落默认' });
        out.io.maxBundleMB = DEFAULT_CONFIG.io.maxBundleMB;
    }
    for (const key of ['autoFixMirrors', 'shareIncludeSampleText']) {
        if (typeof out.io[key] !== 'boolean') out.io[key] = DEFAULT_CONFIG.io[key];
    }
    for (const key of ['enabled', 'recordStack', 'recordTiming', 'redact']) {
        if (typeof out.log[key] !== 'boolean') out.log[key] = DEFAULT_CONFIG.log[key];
    }
    out.configVersion = CONFIG_VERSION;
    return { config: out, issues };
}

export async function initConfig() {
    const loaded = await loadState();
    adoptState(loaded.state);
    runtime.source = loaded.source;
    runtime.recovered = loaded.recovered;
    runtime.corrupt = loaded.corrupt;
    const legacy = getLegacyNamespace();
    if (loaded.source === 'empty' && legacy) {
        const migrated = await migrateLegacy(legacy);
        if (migrated.migrated) {
            const again = await loadState();
            adoptState(again.state);
            runtime.source = 'migrated';
        }
        if (!migrated.migrated && !Object.keys(loaded.state.config).length) {
            runtime.state.config = normalizeConfig(legacy?.settings).config;
        }
    }
    runtime.ready = true;
    runtime.status = runtime.recovered ? STATUS.RECOVERED : STATUS.SAVED;
    emit();
    return status();
}

export function getConfig() {
    const config = clone(runtime.ready ? runtime.state.config : DEFAULT_CONFIG);
    for (const [path, edit] of runtime.pendingConfig) setPath(config, path, edit.value);
    return config;
}
export function getEffective(path) { return getPath(getConfig(), path); }
export function listPacks() { return clone(runtime.state.packs ?? []); }
export function getActive() { return runtime.state.active ? clone(runtime.state.active) : null; }
export function listOrphans() { return clone(runtime.state.orphans ?? []); }

export async function peekHead() {
    const head = await peekState();
    if (!head.state) return null;
    return { revision: head.state.revision, updatedAt: head.state.updatedAt, writerClientId: head.state.writerClientId };
}

/** Detect that another client saved after our baseline; prompt refresh instead of overwriting. */
export async function refreshHead() {
    const head = await peekHead();
    if (!head || runtime.uncertain || runtime.status === STATUS.SAVING) return status();
    if (head.revision > runtime.baseRevision) {
        runtime.stale = true;
        runtime.status = STATUS.STALE;
        emit();
    }
    return status();
}

function enqueue(operation) {
    const next = runtime.queue.then(operation, operation);
    runtime.queue = next;
    return next;
}

function adoptState(state) {
    runtime.state = { ...state, config: normalizeConfig(state.config).config };
    runtime.baseRevision = state.revision;
}

function setFailure(result) {
    runtime.uncertain ||= Boolean(result.uncertain);
    runtime.status = result.conflict ? STATUS.CONFLICT : STATUS.ERROR;
    runtime.conflict = result.conflict
        ? { reason: result.reason, serverRevision: result.serverRevision, localRevision: runtime.baseRevision }
        : null;
    runtime.lastError = result.reason;
    emit();
    return status();
}

async function commitPatch(patch) {
    if (runtime.uncertain) return status();
    runtime.status = STATUS.SAVING;
    runtime.lastError = null;
    emit();

    let result;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            result = await commitState({ baseRevision: runtime.baseRevision, patch, configDefaults: DEFAULT_CONFIG });
        } catch (e) {
            // Exceptions before the main write leave the previous state intact.
            result = { ok: false, retryable: true, reason: e.message };
        }
        if (!result.retryable || attempt === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
    if (!result.ok) return setFailure(result);

    adoptState(result.state);
    runtime.source = 'main';
    runtime.recovered = false;
    runtime.corrupt = false;
    runtime.status = STATUS.SAVED;
    runtime.lastSavedAt = result.state.updatedAt;
    runtime.conflict = null;
    runtime.stale = false;
    emit();
    return status();
}

function discardSettings(through) {
    for (const [path, edit] of runtime.pendingConfig) {
        if (edit.sequence <= through) runtime.pendingConfig.delete(path);
    }
}

async function flushSettings(through) {
    const entries = [...runtime.pendingConfig].filter(([, edit]) => edit.sequence <= through);
    if (!entries.length) return { ...status(), committed: false };
    const config = {};
    for (const [path, edit] of entries) setPath(config, path, edit.value);

    const result = await commitPatch({ config });
    if (result.status !== STATUS.SAVED) return { ...result, committed: false };
    // An edit made during this write belongs to the next queued commit.
    discardSettings(through);
    emit();
    return { ...status(), committed: true };
}

export function flush() {
    const through = runtime.editSequence;
    return enqueue(() => flushSettings(through));
}

/** Set one field; retain this standalone edit for retry until a write confirms it. */
export async function setField(path, value) {
    const trial = getConfig();
    setPath(trial, path, value);
    const { config, issues } = normalizeConfig(trial);
    const effective = getPath(config, path);
    runtime.pendingConfig.set(path, { value: effective, sequence: ++runtime.editSequence });
    return { effective, issues, status: await flush() };
}

export function setActive(active) {
    return enqueue(() => commitPatch({ active: active ? clone(active) : null }));
}

export function upsertPack(entry, { activateIfNone = false, orphanFile = null } = {}) {
    return enqueue(() => {
        const packs = runtime.state.packs.filter((p) => !samePack(p, entry.id, entry.version));
        const overwrites = packs.length !== runtime.state.packs.length;
        packs.push(clone(entry));
        const patch = { packs };
        if (orphanFile) patch.orphans = runtime.state.orphans.filter((item) => item.file !== orphanFile);
        const selected = runtime.state.active;
        const canActivate = !entry.readOnly && !entry.redacted;
        if (samePack(selected, entry.id, entry.version) || (!selected && !overwrites && activateIfNone && canActivate)) {
            patch.active = canActivate ? { id: entry.id, version: entry.version, contentHash: entry.contentHash } : null;
        }
        return commitPatch(patch);
    });
}

function samePack(pack, id, version) {
    return pack?.id === id && String(pack.version) === String(version);
}

export function removePack(id, version) {
    return enqueue(() => {
        const patch = { packs: runtime.state.packs.filter((p) => !samePack(p, id, version)) };
        if (samePack(runtime.state.active, id, version)) patch.active = null;
        return commitPatch(patch);
    });
}

export function addOrphan(orphan) {
    return enqueue(() => commitPatch({
        orphans: [...runtime.state.orphans.filter((item) => item.file !== orphan.file), { ...orphan, at: new Date().toISOString() }],
    }));
}

export function resolveConflict(mode) {
    const through = runtime.editSequence;
    return enqueue(async () => {
        if (mode === 'reload') {
            const loaded = await loadState();
            if (loaded.readError) return setFailure({ reason: loaded.readError });
            adoptState(loaded.state);
            discardSettings(through);
            runtime.conflict = null;
            runtime.stale = false;
            runtime.uncertain = false;
            runtime.lastError = null;
            runtime.source = loaded.source;
            runtime.recovered = loaded.recovered;
            runtime.corrupt = loaded.corrupt;
            runtime.status = loaded.recovered ? STATUS.RECOVERED : STATUS.SAVED;
            emit();
            return status();
        }
        if (mode === 'overwrite') {
            if (runtime.uncertain || !runtime.pendingConfig.size) return { ...status(), committed: false };
            const head = await peekState();
            if (!head.state) return setFailure({ reason: '无法读取最新的服务器状态' });
            adoptState(head.state);
            return flushSettings(through);
        }
        throw new Error('unknown conflict resolution: ' + mode);
    });
}

export function recoverFromBackup() {
    const through = runtime.editSequence;
    return enqueue(async () => {
        runtime.status = STATUS.SAVING;
        emit();
        const result = await restoreBackup({ baseRevision: runtime.baseRevision, configDefaults: DEFAULT_CONFIG });
        if (!result.ok) return { ok: false, reason: result.reason, status: setFailure(result) };

        adoptState(result.state);
        discardSettings(through);
        runtime.source = 'main';
        runtime.recovered = false;
        runtime.corrupt = false;
        runtime.conflict = null;
        runtime.stale = false;
        runtime.uncertain = false;
        runtime.lastError = null;
        runtime.lastSavedAt = result.state.updatedAt;
        runtime.status = STATUS.RECOVERED;
        emit();
        return { ok: true, status: status() };
    });
}

export function exportConfigState() {
    return { stateVersion: 1, config: getConfig(), packs: listPacks(), active: getActive(), orphans: listOrphans() };
}

export function resetConfig() { return replaceConfig(clone(DEFAULT_CONFIG)); }

export function replaceConfig(next) {
    const { config, issues } = normalizeConfig(next);
    return enqueue(async () => {
        const result = await commitPatch({ config });
        return { config: getConfig(), issues, status: result };
    });
}

export function subscribe(fn) { return onStatus(fn); }

