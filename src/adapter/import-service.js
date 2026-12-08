// Import/export orchestration: parse -> validate -> stage -> commit -> state file.
import { buildPack, indexEntry, packFromBundle } from '../core/model.js';
import { PackParseError, parseBundle, parseLooseAssets, splitSourceParts } from '../core/parse.js';
import { validatePack } from '../core/validate.js';
import {
    buildBundleObject, computePayloadHash, sanitizeFileName, suggestPackFileName, toJson,
} from '../core/bundle.js';
import { sha256Hex } from '../core/hashes.js';
import { Logger } from './diag/trace.js';
import { getConfig, initConfig, listPacks, getActive, setActive as storeSetActive, upsertPack, removePack, setField, flush, status as stateStatus, recoverFromBackup, resolveConflict, onStatus, refreshHead, listOrphans, addOrphan } from './store/config-store.js';
import { deletePackFile, readOptionalPackFile, readPackFile, verifyPackFiles, writePackFile } from './store/pack-store.js';

export const logger = new Logger(() => getConfig().log);

const staged = new Map();
let seq = 0;

// Keep package-body operations and explicit state recovery from overlapping on this page.
let packQueue = Promise.resolve();
function runPackMutation(operation) {
    const result = packQueue.then(operation, operation);
    packQueue = result;
    return result;
}

function uuid() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function issueText(issue) {
    const loc = [issue.file, issue.itemId, issue.line ? `第 ${issue.line} 行` : null].filter(Boolean).join(' / ');
    return `${issue.code} ${loc ? `[${loc}] ` : ''}${issue.message}`;
}

export function formatIssues(issues) {
    return [...(issues?.errors ?? []), ...(issues?.warnings ?? [])].map(issueText);
}

function safeName(name) {
    const base = String(name ?? '');
    return /^[a-zA-Z0-9_\-.]{1,128}$/.test(base);
}

async function hashParts(parts) {
    const out = {};
    for (const part of parts) {
        out[part.name] = { name: part.name, bytes: new TextEncoder().encode(part.text).length, sha256: await sha256Hex(part.text) };
    }
    return out;
}

let initPromise = null;
export function initService() {
    if (!initPromise) initPromise = doInitService();
    return initPromise;
}

async function doInitService() {
    const st = await initConfig();
    await refreshMissing();
    return { ...st, packs: listPacks(), active: getActive() };
}

export async function refreshMissing() {
    const packs = listPacks();
    let result = {};
    try {
        result = await verifyPackFiles(packs.map((p) => p.file));
    } catch { /* offline -> keep unknown */ }
    return packs.map((p) => ({ ...p, missing: result[`user/files/${p.file}`] === false }));
}

export function getState() {
    return { config: getConfig(), packs: listPacks(), active: getActive(), orphans: listOrphans(), status: stateStatus() };
}

export function setConfigField(path, value) { return setField(path, value); }
export function saveNow() { return flush(); }
export function refreshStateHead() { return refreshHead(); }
export function recoverState() { return runPackMutation(recoverFromBackup); }
export function resolveSaveConflict(mode) { return runPackMutation(() => resolveConflict(mode)); }
export function subscribeStatus(fn) { return onStatus(fn); }

function findExisting(pack) {
    return listPacks().find((p) => p.id === pack.manifest.id && String(p.version) === String(pack.manifest.version)) ?? null;
}

function disabled(feature) {
    return new PackParseError('SP-E110', `${feature}暂时停用`);
}

function checkConflictMode(mode) {
    if (mode === 'copy') throw disabled('另存为副本');
    if (mode === 'overwrite-redacted') throw disabled('去正文包导入');
    if (!['ask', 'overwrite', 'cancel'].includes(mode)) throw new PackParseError('SP-E104', '无法识别导入冲突策略');
}

function rejectRedacted(pack) {
    if (pack.redacted) throw disabled('去正文包导入');
}

async function verifiedBundle(bundle, file) {
    const pack = await packFromBundle(bundle);
    const coreSha = pack.core.sha256;
    const payloadHash = await computePayloadHash({ coreSha, techniques: pack.techniques, samples: pack.samples, links: pack.links });
    if (bundle.core.sha256 != null && bundle.core.sha256 !== '' && bundle.core.sha256 !== coreSha) {
        throw new PackParseError('SP-E109', '核心正文的 SHA-256 与包内声明不一致', { file });
    }
    const declaredPayload = bundle.integrity?.payloadHash;
    if (declaredPayload != null && declaredPayload !== '' && declaredPayload !== payloadHash) {
        throw new PackParseError('SP-E109', '文风载荷摘要与包内声明不一致', { file });
    }
    return { ...pack, payloadHash };
}

async function persistPack(pack, preferredFile, { existing, orphan }) {
    const cfg = getConfig();
    const maxBytes = cfg.io.maxBundleMB * 1024 * 1024;
    const text = orphan?.text ?? toJson(await buildBundleObject(pack, { profile: 'share' }));
    const orphanFile = orphan?.file;
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > maxBytes) throw new PackParseError('SP-E108', `单文件包超过上限（${(bytes / 1048576).toFixed(1)} MB > ${cfg.io.maxBundleMB} MB）`);
    if (!safeName(preferredFile)) throw new PackParseError('SP-E104', `非法包文件名：${preferredFile}`);

    let packFile = orphanFile ?? preferredFile;
    if (!orphanFile) {
        const indexed = new Set(listPacks().map((entry) => entry.file));
        if (existing && existing.file !== preferredFile) await readOptionalPackFile(existing.file);
        const occupied = await readOptionalPackFile(preferredFile);
        if (existing || indexed.has(preferredFile) || occupied !== null) {
            // The old index and its backup keep their original body until the new index is confirmed.
            const stem = preferredFile.slice(0, -5).slice(0, 80);
            packFile = `${stem}_${uuid()}.json`;
            if (indexed.has(packFile) || await readOptionalPackFile(packFile) !== null) {
                throw new Error('暂存包文件名已被占用，请重新导入');
            }
        }
    }
    let safeToRemove = !orphanFile;
    try {
        let storedText = text;
        if (!orphanFile) {
            let uploadError;
            try { await writePackFile(packFile, text); }
            catch (error) { uploadError = error; }
            storedText = await readOptionalPackFile(packFile);
            if (storedText !== text) throw uploadError ?? new Error('回读的包体与本次写入不一致');
        }
        const saved = await verifiedBundle(parseBundle(storedText, packFile), packFile);
        const entry = { ...indexEntry(saved, packFile), payloadHash: saved.payloadHash, bytes };
        // Publish the verified bundle and its selection binding together.
        const result = await upsertPack(entry, { activateIfNone: !saved.readOnly, orphanFile });
        if (result.uncertain) safeToRemove = false;
        if (result.status !== 'saved') throw new Error(`状态提交失败：${result.lastError ?? result.status}`);
        return { entry, bytes };
    } catch (error) {
        if (safeToRemove) {
            try {
                await deletePackFile(packFile, { allowMissing: true });
                if (await readOptionalPackFile(packFile) !== null) throw new Error('回读发现暂存包仍存在');
            } catch (rollbackError) {
                throw new Error(`${error.message}。暂存包 ${packFile} 清理未确认：${rollbackError.message}`);
            }
        }
        throw error;
    }
}

function stage(pack, packFile, source) {
    const token = `stage-${++seq}`;
    staged.set(token, { pack, packFile, source, at: Date.now() });
    if (staged.size > 20) staged.delete(staged.keys().next().value);
    return token;
}

export function previewImport(token) {
    const item = staged.get(token);
    if (!item) return null;
    return {
        token,
        readOnly: item.pack.readOnly,
        name: item.pack.manifest.name,
        version: item.pack.manifest.version,
        counts: item.pack.derived.stats.counts,
        bytes: new TextEncoder().encode(JSON.stringify(item.pack)).length,
    };
}

async function buildFromParts(parts, { autoFixMirrors }) {
    const cfg = getConfig();
    const { manifest, files } = splitSourceParts(parts);
    const parsed = parseLooseAssets(files);
    const sourceFiles = await hashParts(parts);
    const pack = await buildPack({
        manifestRaw: manifest,
        styleText: files.core.text,
        techniques: parsed.techniques,
        samples: parsed.samples,
        links: parsed.links,
        sourceFiles,
    });
    const issues = validatePack(pack, { autoFixMirrors: autoFixMirrors ?? cfg.io.autoFixMirrors });
    return { pack, issues };
}

function commitNew(pack, conflicts, trace, orphan = null) {
    return runPackMutation(async () => {
        if (stateStatus().uncertain) throw new Error('主状态未确认，请先重新加载服务器状态');
        const existing = findExisting(pack);
        if (existing && !conflicts && !orphan) throw new Error('同版本文风包刚刚更新，请重新发起导入');
        if (orphan && (!listOrphans().some((item) => item.file === orphan.file) || await readPackFile(orphan.file) !== orphan.text)) {
            throw new Error('孤儿文件已变化，请重新加载包列表');
        }
        const preferredFile = suggestPackFileName(pack);
        const stored = await persistPack(pack, preferredFile, { existing, orphan });
        trace.info('SP-I101', 'store', `已存储 ${stored.entry.name} v${stored.entry.version}`, { file: stored.entry.file, bytes: stored.bytes });
        return { ...stored, readOnly: stored.entry.readOnly };
    });
}

/**
 * Unified entry point for five loose files.
 * @param {{name:string,text:string}[]} parts
 * @param {{onConflict?:'ask'|'overwrite'|'cancel', autoFixMirrors?:boolean}} opts
 */
export async function importLooseParts(parts, { onConflict = 'ask', autoFixMirrors = null } = {}) {
    const trace = logger.startTrace('import', 'asset-loader');
    const cfg = getConfig();
    try {
        checkConflictMode(onConflict);
        for (const part of parts) {
            const bytes = new TextEncoder().encode(part.text).length;
            if (bytes > (cfg?.io?.maxBundleMB ?? 50) * 1024 * 1024) throw new PackParseError('SP-E108', `${part.name} 超过单文件大小上限`);
        }
        trace.mark('parse');
        const { pack, issues } = await buildFromParts(parts, { autoFixMirrors });
        rejectRedacted(pack);
        for (const w of issues.warnings) trace.warn(w.code, 'validate', w.message, { file: w.file, itemId: w.itemId });
        if (issues.errors.length) {
            for (const e of issues.errors) trace.error(e.code, 'validate', e.message, { file: e.file, itemId: e.itemId, line: e.line });
            const run = await trace.commit({ result: 'rejected', errors: issues.errors.length }, { config: cfg });
            return { ok: false, traceId: run.traceId, errors: issues.errors, warnings: issues.warnings, messages: formatIssues(issues) };
        }
        const existing = findExisting(pack);
        if (existing && onConflict === 'ask') {
            const token = stage(pack, suggestPackFileName(pack), 'loose');
            const run = await trace.commit({ result: 'conflict', id: existing.id, version: existing.version }, { config: cfg });
            return { ok: false, conflict: true, token, existing, preview: previewImport(token), traceId: run.traceId, errors: [], warnings: issues.warnings, messages: [] };
        }
        if (existing && onConflict === 'cancel') {
            const run = await trace.commit({ result: 'cancelled', id: existing.id }, { config: cfg });
            return { ok: false, cancelled: true, traceId: run.traceId, errors: [], warnings: issues.warnings, messages: [] };
        }
        const committed = await commitNew(pack, existing, trace);
        const run = await trace.commit({ result: 'imported', id: committed.entry.id, version: committed.entry.version, bytes: committed.bytes, counts: committed.entry.counts }, { config: cfg });
        return { ok: true, traceId: run.traceId, ...committed, issues, warnings: issues.warnings };
    } catch (e) {
        const code = e instanceof PackParseError ? e.code : 'SP-E103';
        trace.error(code, 'import', e.message ?? String(e), { file: e.file, line: e.line, stack: e.stack });
        const run = await trace.commit({ result: 'error', message: e.message ?? String(e) }, { config: cfg });
        return { ok: false, traceId: run.traceId, errors: [{ code, level: 'E', message: e.message ?? String(e), file: e.file, line: e.line }], warnings: [], messages: [`${code} ${e.message ?? e}`] };
    }
}

export function importBundleText(text, name = 'bundle.stylepack.json', options = {}) {
    return importBundle(text, name, options);
}

async function importBundle(text, name, { onConflict = 'ask' }, orphan = null) {
    const trace = logger.startTrace('import', 'asset-loader');
    const cfg = getConfig();
    try {
        checkConflictMode(onConflict);
        const bytes = new TextEncoder().encode(text).length;
        if (bytes > (cfg?.io?.maxBundleMB ?? 50) * 1024 * 1024) throw new PackParseError('SP-E108', `单文件包超过上限（${(bytes / 1048576).toFixed(1)} MB）`);
        if (!safeName(name)) throw new PackParseError('SP-E104', `非法文件名（仅允许字母数字、_ - .）：${name}`);
        if (!name.toLowerCase().endsWith('.json')) throw new PackParseError('SP-E104', `单文件包必须是 .json：${name}`);
        trace.mark('parse');
        const bundle = parseBundle(text, name);
        const pack = await verifiedBundle(bundle, name);
        rejectRedacted(pack);
        pack.manifest._stylepack = {
            imported_at: new Date().toISOString(),
            original_schema_version: pack.schemaVersion,
            original_id_present: Boolean(bundle.pack?.id),
            source_files: bundle.pack?._stylepack?.source_files ?? {},
            bundle_integrity: bundle.integrity ?? null,
        };
        const issues = validatePack(pack, { autoFixMirrors: false });
        if (!bundle.core.sha256 || !bundle.integrity?.payloadHash) {
            issues.warnings.push({ code: 'SP-W119', level: 'W', file: name, message: '包内摘要未完整声明，已根据实际资产计算' });
        }
        if (issues.errors.length) {
            for (const e of issues.errors) trace.error(e.code, 'validate', e.message, { file: e.file, itemId: e.itemId });
            const run = await trace.commit({ result: 'rejected', errors: issues.errors.length }, { config: cfg });
            return { ok: false, traceId: run.traceId, errors: issues.errors, warnings: issues.warnings, messages: formatIssues(issues) };
        }
        const existing = findExisting(pack);
        if (existing && onConflict === 'ask') {
            const token = stage(pack, suggestPackFileName(pack), 'bundle');
            const run = await trace.commit({ result: 'conflict', id: existing.id, version: existing.version }, { config: cfg });
            return { ok: false, conflict: true, token, existing, preview: previewImport(token), traceId: run.traceId, errors: [], warnings: issues.warnings, messages: [] };
        }
        if (existing && onConflict === 'cancel') {
            const run = await trace.commit({ result: 'cancelled' }, { config: cfg });
            return { ok: false, cancelled: true, traceId: run.traceId, errors: [], warnings: issues.warnings, messages: [] };
        }
        const committed = await commitNew(pack, existing, trace, orphan);
        const run = await trace.commit({ result: 'imported', id: committed.entry.id, version: committed.entry.version, bytes: committed.bytes }, { config: cfg });
        return { ok: true, traceId: run.traceId, ...committed, issues, warnings: issues.warnings };
    } catch (e) {
        const code = e instanceof PackParseError ? e.code : (e.code ?? 'SP-E103');
        trace.error(code, 'import', e.message ?? String(e), { file: e.file, line: e.line, stack: e.stack });
        const run = await trace.commit({ result: 'error', message: e.message ?? String(e) }, { config: cfg });
        return { ok: false, traceId: run.traceId, errors: [{ code, level: 'E', message: e.message ?? String(e) }], warnings: [], messages: [`${code} ${e.message ?? e}`] };
    }
}

export async function resolveImport(token, action) {
    const item = staged.get(token);
    if (!item) return { ok: false, reason: 'expired' };
    if (action === 'cancel') {
        staged.delete(token);
        return { ok: false, cancelled: true };
    }
    const trace = logger.startTrace('import', 'asset-loader');
    try {
        if (action === 'copy') throw disabled('另存为副本');
        if (action !== 'overwrite') throw new PackParseError('SP-E104', '无法识别导入操作');
        const existing = findExisting(item.pack);
        const committed = await commitNew(item.pack, existing, trace);
        staged.delete(token);
        const run = await trace.commit({ result: 'imported', id: committed.entry.id, action }, { config: getConfig() });
        return { ok: true, traceId: run.traceId, ...committed };
    } catch (e) {
        trace.error(e.code ?? 'SP-E103', 'import', e.message ?? String(e), { stack: e.stack });
        const run = await trace.commit({ result: 'error', message: e.message }, { config: getConfig() });
        return { ok: false, traceId: run.traceId, errors: [{ code: e.code ?? 'SP-E103', level: 'E', message: e.message }], messages: [`${e.code ?? 'SP-E103'} ${e.message}`] };
    }
}

function indexedPack(ref) {
    if (typeof ref === 'string') return listPacks().find((p) => p.id === ref);
    return ref && listPacks().find((p) => p.id === ref.id && String(p.version) === String(ref.version));
}

async function readIndexedPack(entry, signal) {
    const text = await readPackFile(entry.file, signal);
    const pack = await verifiedBundle(parseBundle(text, entry.file), entry.file);
    if (pack.manifest.id !== entry.id || String(pack.manifest.version) !== String(entry.version)) {
        throw new PackParseError('SP-E109', '回读的包 ID 或版本与索引不一致', { file: entry.file });
    }
    const { errors } = validatePack(pack);
    if (errors.length) throw new PackParseError(errors[0].code, '回读的文风包未通过结构或关联校验', { file: entry.file });
    const stale = pack.contentHash !== entry.contentHash
        || (Boolean(entry.payloadHash) && pack.payloadHash !== entry.payloadHash);
    return { ...pack, _stale: stale, _entry: entry };
}

export async function loadPack(ref) {
    const entry = indexedPack(ref);
    if (!entry) throw new Error('文风包不存在');
    return readIndexedPack(entry);
}

function canActivate(entry, pack) {
    return !entry.readOnly && !entry.redacted && !pack.readOnly && !pack.redacted;
}

export function loadActive({ signal } = {}) {
    return runPackMutation(async () => {
        const active = getActive();
        if (!active) return null;
        const entry = indexedPack(active);
        if (!entry) return { active, missing: true, reason: 'missing', pack: null };
        try {
            const pack = await readIndexedPack(entry, signal);
            if (!canActivate(entry, pack)) return { active, entry, reason: 'readonly', pack: null };
            if (pack._stale || pack.contentHash !== active.contentHash) {
                return { active, entry, stale: true, reason: 'integrity', pack: null };
            }
            return { active, entry, pack, stale: false };
        } catch (e) {
            const reason = e.code === 'SP-E109' ? 'integrity' : 'unreadable';
            return { active, entry, reason, pack: null, error: String(e?.message ?? e) };
        }
    });
}

export function activatePack(ref) {
    return runPackMutation(async () => {
        const entry = indexedPack(ref);
        if (!entry) return { ok: false, reason: 'missing', message: '文风包不存在' };
        let pack;
        try { pack = await readIndexedPack(entry); }
        catch (e) { return { ok: false, reason: 'unreadable', message: e.message }; }
        if (!canActivate(entry, pack)) return { ok: false, reason: 'readonly', message: '只读包不能激活，请使用中文完整包' };
        if (pack._stale) return { ok: false, reason: 'integrity', message: '文风包与索引摘要不一致，请重新导入完整包' };
        return saveSelection({ id: pack.manifest.id, version: pack.manifest.version, contentHash: pack.contentHash });
    });
}

export function deactivatePack() {
    return runPackMutation(() => saveSelection(null));
}

async function saveSelection(active) {
    const st = await storeSetActive(active);
    return { ok: st.status === 'saved', active: getActive(), status: st, reason: st.status, message: st.lastError };
}

export function deletePack(ref) {
    return runPackMutation(() => deleteConfirmedPack(ref));
}

async function deleteConfirmedPack(ref) {
    const entry = listPacks().find((item) => item.id === ref.id && String(item.version) === String(ref.version));
    if (!entry) return { ok: false, error: '文风包不存在' };
    const trace = logger.startTrace('index', 'pack-manager');
    try {
        // Index first: if the state commit fails we keep both the pack and the file usable.
        const st = await removePack(entry.id, entry.version);
        if (st.status !== 'saved') {
            trace.error('SP-E803', 'storage', `删除失败（状态未提交）：${st.status}`, { file: entry.file });
            return { ok: false, error: `状态提交失败：${st.status}` };
        }
        try {
            await deletePackFile(entry.file);
            trace.info('SP-I201', 'storage', `已删除 ${entry.name} v${entry.version}`, { file: entry.file });
            return { ok: true, orphan: false };
        } catch (fileError) {
            const orphan = { file: entry.file, id: entry.id, version: entry.version, reason: String(fileError?.message ?? fileError) };
            const recorded = await addOrphan(orphan);
            if (recorded.status !== 'saved') {
                trace.warn('SP-W804', 'storage', `索引已移除，文件删除及孤儿记录写入均失败：${entry.file}`, orphan);
                return { ok: true, orphan: true, orphanInfo: orphan, message: `索引已移除，文件仍在：${entry.file}。孤儿记录未确认，请手动检查文件。` };
            }
            trace.warn('SP-W804', 'storage', `索引已移除但文件删除失败，已记为孤儿：${entry.file}`, orphan);
            return { ok: true, orphan: true, orphanInfo: orphan, message: '文件删除失败，已记入孤儿列表，可手动恢复或删除' };
        }
    } catch (e) {
        trace.error('SP-E803', 'storage', `删除失败：${e.message}`, { file: entry.file, stack: e.stack });
        return { ok: false, error: String(e.message ?? e) };
    } finally {
        await trace.commit({ result: 'delete', id: entry.id, version: entry.version }, { config: getConfig() });
    }
}

export function listOrphanFiles() { return listOrphans(); }

/** Re-adopt an orphan file back into the index by importing its bundle text. */
export async function recoverOrphan(orphan) {
    const trace = logger.startTrace('index', 'orphan-recovery');
    try {
        const text = await readPackFile(orphan.file);
        const result = await importBundle(text, orphan.file, { onConflict: 'overwrite' }, { file: orphan.file, text });
        if (!result.ok) {
            trace.error('SP-E802', 'orphan', `孤儿恢复失败：${orphan.file}`, { result: result.messages });
            return { ok: false, error: (result.messages ?? []).join('；') || '导入失败' };
        }
        trace.info('SP-I201', 'orphan', `孤儿已重新纳入索引：${orphan.file}`, { id: result.entry.id, version: result.entry.version });
        return { ok: true, entry: result.entry };
    } catch (e) {
        trace.error('SP-E802', 'orphan', `孤儿恢复失败：${e.message}`, { file: orphan.file, stack: e.stack });
        return { ok: false, error: String(e.message ?? e) };
    }
}

export async function exportPackText() {
    throw disabled('单包导出与分享');
}

export async function exportArchive() {
    throw disabled('归档导出');
}

export async function importArchiveText() {
    const error = disabled('归档导入');
    return { ok: false, code: error.code, error: error.message };
}

export async function verifyAll() {
    return refreshMissing();
}

export function listPackEntries() {
    return listPacks();
}

export { sanitizeFileName };







