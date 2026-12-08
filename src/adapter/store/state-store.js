// Dedicated state file for ST-StylePack (never touches SillyTavern settings.json).
// Path: <user>/files/stylepack_state.json ; backup: stylepack_state.bak.json
import { headers } from '../st/context.js';

export const STATE_FILE = 'stylepack_state.json';
export const BACKUP_FILE = 'stylepack_state.bak.json';
export const STATE_KIND = 'st-stylepack-state';
export const STATE_VERSION = 1;
export const FILES_PREFIX = 'user/files/';

const CLIENT_ID = (globalThis.crypto?.randomUUID?.() ?? `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);

export function clientId() { return CLIENT_ID; }

export function defaultState() {
    return {
        kind: STATE_KIND,
        stateVersion: STATE_VERSION,
        revision: 0,
        updatedAt: null,
        writerClientId: null,
        config: {},
        packs: [],
        active: null,
        orphans: [],
    };
}

function stateUrl(name) {
    return `/${FILES_PREFIX}${name}`;
}

async function readRaw(name) {
    const res = await fetch(stateUrl(name), { headers: headers(), cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`读取 ${name} 失败（HTTP ${res.status}）`);
    return res.text();
}

function mergeConfig(base, patch) {
    const out = { ...(base ?? {}) };
    for (const [group, value] of Object.entries(patch ?? {})) {
        out[group] = value && typeof value === 'object' && !Array.isArray(value)
            ? { ...(out[group] ?? {}), ...value }
            : value;
    }
    return out;
}

function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return btoa(binary);
}

async function writeRaw(name, text) {
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ name, data: toBase64(text) }),
    });
    if (!res.ok) throw new Error(`写入 ${name} 失败（HTTP ${res.status}）`);
    return res.json().catch(() => ({}));
}

export function normalizeState(raw) {
    if (!raw || raw.kind !== STATE_KIND || typeof raw !== 'object') return null;
    const state = {
        kind: STATE_KIND,
        stateVersion: STATE_VERSION,
        revision: Number.isFinite(raw.revision) ? raw.revision : 0,
        updatedAt: raw.updatedAt ?? null,
        writerClientId: raw.writerClientId ?? null,
        config: raw.config && typeof raw.config === 'object' ? raw.config : {},
        packs: Array.isArray(raw.packs) ? raw.packs : [],
        active: raw.active && typeof raw.active === 'object' ? raw.active : null,
        orphans: Array.isArray(raw.orphans) ? raw.orphans : [],
    };
    return state;
}

/**
 * Load state from the dedicated file. Falls back to the backup file and reports recovery.
 * @returns {Promise<{state: object, source: 'main'|'backup'|'empty', recovered: boolean, corrupt: boolean}>}
 */
export async function loadState() {
    let corrupt = false;
    let readError = null;
    try {
        const text = await readRaw(STATE_FILE);
        const parsed = parseState(text);
        if (parsed) return { state: parsed, source: 'main', recovered: false, corrupt: false };
        corrupt = text !== null;
    } catch (e) {
        corrupt = true;
        readError = e.message;
    }
    let backup = null;
    try {
        backup = parseState(await readRaw(BACKUP_FILE));
    } catch { /* ignore */ }
    if (backup) return { state: backup, source: 'backup', recovered: true, corrupt, readError };
    return { state: defaultState(), source: 'empty', recovered: false, corrupt, readError };
}

async function backupCurrent(rawText) {
    if (rawText === null) return;
    try {
        await writeRaw(BACKUP_FILE, rawText);
    } catch (e) {
        console.warn('[STSP] 写入恢复备份失败', e);
    }
}

/**
 * Compare-and-swap style commit. Field-level merge: only `patch` keys overwrite.
 * @param {{baseRevision:number, patch:object, configDefaults?:object}} input
 */
export async function commitState({ baseRevision, patch, configDefaults }) {
    const currentText = await readRaw(STATE_FILE);
    const current = parseState(currentText);
    const serverRevision = current?.revision ?? 0;
    if (current === null && baseRevision !== 0) {
        return { ok: false, conflict: true, reason: 'missing', serverRevision };
    }
    if (current !== null && serverRevision !== baseRevision) {
        return { ok: false, conflict: true, reason: 'revision', serverRevision, serverState: current };
    }
    const base = current ?? defaultState();
    const next = {
        ...base,
        revision: serverRevision + 1,
        updatedAt: new Date().toISOString(),
        writerClientId: CLIENT_ID,
        config: mergeConfig(mergeConfig(configDefaults, base.config), patch.config),
        packs: patch.packs !== undefined ? patch.packs : base.packs,
        active: patch.active !== undefined ? patch.active : base.active,
        orphans: patch.orphans !== undefined ? patch.orphans : base.orphans,
    };
    if (current) await backupCurrent(currentText);
    return writeVerifiedState(next, currentText);
}

async function writeVerifiedState(next, previousText) {
    const text = JSON.stringify(next, null, 2);
    let writeError;
    try {
        await writeRaw(STATE_FILE, text);
    } catch (e) {
        writeError = e.message;
    }
    let reason = '回读的状态内容与本次写入不一致';
    // A response may be lost after upload. Read before deciding whether it is safe to retry.
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const stored = await readRaw(STATE_FILE);
            if (stored === text) return { ok: true, state: next, revision: next.revision };
            if (stored === previousText) return { ok: false, retryable: true, reason: writeError ?? '主状态文件未写入' };
        } catch (e) {
            reason = e.message;
        }
    }
    return { ok: false, uncertain: true, reason: `无法确认主状态文件是否保存：${reason}` };
}

/** Restore without rotating the recovery source into the (possibly corrupt) main file. */
export async function restoreBackup({ baseRevision = 0, configDefaults } = {}) {
    try {
        const text = await readRaw(BACKUP_FILE);
        if (text === null) return { ok: false, reason: '没有可用的状态备份' };
        const backup = parseState(text);
        if (!backup) return { ok: false, reason: '状态备份损坏或格式无效' };
        const currentText = await readRaw(STATE_FILE);
        const next = {
            ...backup,
            revision: Math.max(baseRevision, backup.revision, parseState(currentText)?.revision ?? 0) + 1,
            updatedAt: new Date().toISOString(),
            writerClientId: CLIENT_ID,
            config: mergeConfig(configDefaults, backup.config),
        };
        return await writeVerifiedState(next, currentText);
    } catch (e) {
        return { ok: false, reason: e.message };
    }
}

function parseState(text) {
    try { return normalizeState(JSON.parse(text)); }
    catch { return null; }
}

/** One-time migration from the legacy extensionSettings namespace (read-only for that store). */
export async function migrateLegacy(legacy) {
    if (!legacy) return { migrated: false };
    const hasPacks = Array.isArray(legacy.packIndex) && legacy.packIndex.length > 0;
    const hasSettings = legacy.settings && typeof legacy.settings === 'object';
    if (!hasPacks && !hasSettings) return { migrated: false };
    const patch = {
        config: hasSettings ? legacy.settings : {},
        packs: hasPacks ? legacy.packIndex : [],
        active: legacy.settings?.general?.activePackId ? { id: legacy.settings.general.activePackId } : null,
    };
    const result = await commitState({ baseRevision: 0, patch });
    return { migrated: result.ok, conflict: !!result.conflict, revision: result.revision };
}

/** Read the current head without normalization fallback/migration (used for stale detection). */
export async function peekState() {
    try {
        const text = await readRaw(STATE_FILE);
        if (text === null) return { state: null, raw: null };
        return { state: normalizeState(JSON.parse(text)), raw: text };
    } catch {
        return { state: null, raw: null };
    }
}

export async function readFileText(name) {
    return readRaw(name);
}



