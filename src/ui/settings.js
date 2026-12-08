import { esc, el, badge, fmtBytes, fmtTime } from './format.js';
import { openPackViewer } from './viewer.js';
import { confirmDialog } from './modal.js';
import {
    activatePack, deactivatePack, deletePack, getState, importBundleText, importLooseParts, initService,
    loadActive, loadPack, recoverState, resolveImport, resolveSaveConflict,
    saveNow, setConfigField, subscribeStatus, verifyAll, refreshStateHead, listOrphanFiles, recoverOrphan,
} from '../adapter/import-service.js';
import { probe } from '../adapter/st/compat.js';

const FIELDS = [
    { path: 'io.importOnIdConflict', label: '同 ID 同版本冲突处理', type: 'select', options: [['ask', '每次询问'], ['overwrite', '覆盖']], desc: '导入时遇到相同 id+version 的默认行为', def: 'ask' },
    { path: 'io.autoFixMirrors', label: '自动修复镜像字段', type: 'checkbox', desc: '以 link.json 为准修正 sample_ids / technique_ids；只作用于导入副本，不写回原文件', def: true },
    { path: 'io.maxBundleMB', label: '单包大小上限（MB）', type: 'number', min: 1, max: 200, desc: '超过上限的包会被拒绝导入', def: 50 },
];

const state = { root: null, env: null, entries: [], selection: null, activation: null, config: null, saveStatus: null, unsubscribe: null };

const getPath = (obj, path) => path.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), obj);

export async function mount(root) {
    state.root = root;
    bindTabs(root);
    bindActions(root);
    await initService();
    await reloadState(root);
    renderConfigForm(root);
    renderEnv(root);
    state.unsubscribe = subscribeStatus((status) => renderSaveStatus(root, status));
    renderSaveStatus(root, getState().status);
    const onHeadCheck = async () => {
        if (document.visibilityState !== 'visible') return;
        await refreshStateHead();
        renderSaveStatus(root, getState().status);
    };
    document.addEventListener('visibilitychange', onHeadCheck);
    window.addEventListener('focus', onHeadCheck);
}

async function reloadState(root) {
    const snap = getState();
    state.config = snap.config;
    const [entries, activation] = await Promise.all([verifyAll().catch(() => snap.packs), loadActive()]);
    state.entries = entries;
    state.selection = activation?.active ?? null;
    state.activation = activation;
    renderPacks(root);
}

function bindTabs(root) {
    const tabs = root.querySelectorAll('.stsp-tab');
    const panels = root.querySelectorAll('.stsp-panel');
    tabs.forEach((btn) => btn.addEventListener('click', () => {
        tabs.forEach((b) => b.classList.toggle('is-active', b === btn));
        panels.forEach((p) => p.classList.toggle('is-hidden', p.dataset.panel !== btn.dataset.tab));
    }));
}

function bindActions(root) {
    root.querySelector('#stsp-refresh').addEventListener('click', () => reloadState(root));
    root.querySelector('#stsp-recover').addEventListener('click', async () => {
        const r = await recoverState();
        if (r.ok) { await reloadState(root); renderConfigForm(root); toast('已从备份恢复'); }
        else toast(`恢复失败：${r.reason}`, 'error');
    });
    root.querySelector('#stsp-input-files').addEventListener('change', (e) => handleFiles(root, e.target, 'loose'));
    root.querySelector('#stsp-input-folder').addEventListener('change', (e) => handleFiles(root, e.target, 'folder'));
    root.querySelector('#stsp-input-bundle').addEventListener('change', (e) => handleFiles(root, e.target, 'bundle'));
    root.querySelector('#stsp-reset-config').addEventListener('click', async () => {
        if (!window.confirm('恢复默认设置？文风包、归档与日志不会被删除。')) return;
        for (const f of FIELDS) {
            const def = f.def;
            await setConfigField(f.path, def);
        }
        await reloadState(root);
        renderConfigForm(root);
        toast('已恢复默认设置');
    });
    root.querySelector('#stsp-pack-list').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (btn) onPackAction(root, btn.dataset.action, btn.dataset.id, btn.dataset.version);
    });
    root.querySelector('#stsp-orphans').addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-action="recover-orphan"]');
        if (!btn) return;
        const orphan = listOrphanFiles().find((o) => o.file === btn.dataset.file);
        if (!orphan) return;
        const r = await recoverOrphan(orphan);
        if (r.ok) { toast('孤儿已重新纳入索引'); await reloadState(root); }
        else toast(`恢复失败：${r.error}`, 'error');
    });
    root.querySelector('#stsp-banner').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-banner]');
        if (btn) onBannerAction(root, btn.dataset.banner);
    });
}

function toast(message, type = 'info') {
    try { window.toastr?.[type]?.(message, undefined, { escapeHtml: true }); } catch { /* ignore */ }
    console.log(`[STSP] ${message}`);
}

function renderSaveStatus(root, status) {
    state.saveStatus = status;
    const badgeEl = root.querySelector('#stsp-save-status');
    const recover = root.querySelector('#stsp-recover');
    const banner = root.querySelector('#stsp-banner');
    const labels = { idle: '就绪', saving: '保存中…', saved: '已保存', error: '保存失败', conflict: '保存冲突', stale: '有更新待刷新', recovered: '已从备份恢复' };
    badgeEl.textContent = labels[status.status] ?? status.status;
    badgeEl.className = `stsp-badge ${status.status === 'error' || status.status === 'conflict' ? 'is-warn' : status.status === 'saved' ? 'is-active' : ''}`;
    badgeEl.title = status.lastSavedAt ? `最近保存：${fmtTime(status.lastSavedAt)} · revision ${status.baseRevision}` : `revision ${status.baseRevision}`;
    recover.classList.toggle('is-hidden', !(status.recovered || status.corrupt));

    if (status.status === 'stale') {
        banner.className = 'stsp-banner is-warn';
        banner.innerHTML = `<div>其他设备已更新状态（本地 revision ${esc(String(status.baseRevision))}）。为避免用旧配置覆盖已保存字段，请先刷新。</div>
          <div class="stsp-row stsp-wrap"><button class="menu_button" data-banner="reload">刷新</button></div>`;
    } else if (status.status === 'conflict') {
        banner.className = 'stsp-banner is-warn';
        banner.innerHTML = `<div>检测到其他客户端已更新状态（服务器 revision ${esc(String(status.conflict?.serverRevision ?? '?'))}，本地 ${esc(String(status.conflict?.localRevision ?? '?'))}）。为避免覆盖，已暂停保存。</div>
          <div class="stsp-row stsp-wrap">
            <button class="menu_button" data-banner="reload">重新加载服务器状态</button>
            ${status.pending.fields.length ? '<button class="menu_button" data-banner="overwrite">用本地覆盖</button>' : ''}
          </div>`;
    } else if (status.status === 'error') {
        banner.className = 'stsp-banner is-warn';
        const action = status.uncertain
            ? '<button class="menu_button" data-banner="reload">重新加载服务器状态</button>'
            : status.pending.fields.length ? '<button class="menu_button" data-banner="retry">重试保存</button>' : '';
        banner.innerHTML = `<div>保存失败：${esc(status.lastError ?? '未知错误')}</div>${action ? `<div class="stsp-row">${action}</div>` : ''}`;
    } else if (status.recovered || status.corrupt) {
        banner.className = 'stsp-banner';
        banner.innerHTML = `<div>状态文件缺失或损坏，已使用${status.recovered ? '最近备份' : '默认值'}。可尝试恢复备份。</div>`;
    } else {
        banner.className = 'stsp-banner is-hidden';
        banner.innerHTML = '';
    }
}

async function onBannerAction(root, action) {
    if (action === 'reload') {
        const result = await resolveSaveConflict('reload');
        if (result.status === 'error') { toast(`重新加载失败：${result.lastError}`, 'error'); return; }
        await reloadState(root);
        renderConfigForm(root);
        toast('已重新加载服务器状态');
    } else if (action === 'overwrite') {
        const result = await resolveSaveConflict('overwrite');
        if (!result.committed) { toast(`保存失败：${result.lastError ?? result.status}`, 'error'); return; }
        await reloadState(root);
        renderConfigForm(root);
        toast('已用本地状态覆盖');
    } else if (action === 'retry') {
        const result = await saveNow();
        if (!result.committed) { toast(`重试保存失败：${result.lastError ?? result.status}`, 'error'); return; }
        await reloadState(root);
        renderConfigForm(root);
        toast('已重试保存');
    }
}

async function renderEnv(root) {
    const target = root.querySelector('#stsp-env');
    try {
        const info = await probe();
        state.env = info;
        target.textContent = `酒馆 ${info.version ?? '未知'}${info.warnings.length ? ` · ${info.warnings.map((w) => w.message).join('；')}` : ' · 接口就绪'}`;
    } catch (e) {
        target.textContent = `环境探测失败：${e.message}`;
    }
}

function renderOrphans(root) {
    const box = root.querySelector('#stsp-orphans');
    if (!box) return;
    const orphans = listOrphanFiles();
    if (!orphans.length) { box.classList.add('is-hidden'); box.innerHTML = ''; return; }
    box.classList.remove('is-hidden');
    box.innerHTML = `<div class="stsp-banner is-warn"><div><b>孤儿文件 ${orphans.length} 个</b>（索引已移除但文件仍在）。可重新纳入索引或手动删除。</div>
      <div class="stsp-row stsp-wrap">${orphans.map((o) => `<span class="stsp-muted">${esc(o.file)}（${esc(o.id)} v${esc(o.version)}）</span><button class="menu_button" data-action="recover-orphan" data-file="${esc(o.file)}">重新纳入索引</button>`).join('')}</div>
      <div class="stsp-muted">手动删除：在酒馆文件管理中删除 user/files/${esc(orphans[0].file)}，或重新纳入后从包列表删除。</div></div>`;
}

function isSelected(entry) {
    return state.selection?.id === entry.id && String(state.selection.version) === String(entry.version);
}

function isActive(entry) {
    return Boolean(state.activation?.pack) && isSelected(entry);
}

function renderPacks(root) {
    const list = root.querySelector('#stsp-pack-list');
    const empty = root.querySelector('#stsp-pack-empty');
    const activeBox = root.querySelector('#stsp-active');
    empty.classList.toggle('is-hidden', state.entries.length > 0);
    if (state.entries.length) renderOrphans(root);
    if (state.selection) {
        const a = state.selection;
        const active = Boolean(state.activation?.pack);
        const issues = { missing: '包不在索引中', readonly: '需要中文完整包', integrity: '摘要不一致', unreadable: '包体读取或校验失败' };
        const problem = issues[state.activation?.reason] ?? '资产暂不可用';
        activeBox.classList.remove('is-hidden');
        activeBox.innerHTML = `<b>${active ? '当前使用' : '当前选择'}</b> ${esc(a.id)} <span class="stsp-muted">v${esc(String(a.version ?? '未知'))} · ${esc(String(a.contentHash ?? '').slice(0, 12))}…</span>
          ${active ? '' : badge(`未生效 · ${problem}`, 'is-warn')}`;
    } else {
        activeBox.classList.add('is-hidden');
    }
    list.innerHTML = state.entries.map((entry) => {
        const active = isActive(entry);
        const selected = isSelected(entry);
        const readOnly = entry.readOnly || entry.redacted;
        return `<div class="stsp-pack">
          <div class="stsp-pack-head">
            <span class="stsp-pack-name">${esc(entry.name)}</span>
            ${badge(`v${entry.version}`)}
            ${active ? badge('当前使用', 'is-active') : selected ? badge('当前选择未生效', 'is-warn') : ''}
            ${readOnly ? badge(entry.redacted ? '只读（去正文包）' : '只读（非中文）', 'is-warn') : ''}
            ${entry.missing ? badge('文件缺失', 'is-warn') : ''}
          </div>
          <div class="stsp-pack-meta stsp-muted">
            <span>技法 ${entry.counts?.techniques ?? '?'}</span>
            <span>原文 ${entry.counts?.samples ?? '?'}</span>
            <span>关联 ${entry.counts?.links ?? '?'}</span>
            <span>证据 ${entry.counts?.evidence ?? '?'}</span>
            <span>核心 ${entry.chars?.core ?? '?'} 字符</span>
            <span>导入 ${esc(fmtTime(entry.importedAt))}</span>
          </div>
          <div class="stsp-pack-actions stsp-wrap">
            <button class="menu_button" data-action="activate" data-id="${esc(entry.id)}" data-version="${esc(entry.version)}" ${readOnly && !selected ? 'disabled title="只读包不能激活"' : ''}>${selected ? '取消当前' : '设为当前'}</button>
            <button class="menu_button" data-action="view" data-id="${esc(entry.id)}" data-version="${esc(entry.version)}">查看资产</button>
            <button class="menu_button" data-action="delete" data-id="${esc(entry.id)}" data-version="${esc(entry.version)}">删除</button>
          </div>
        </div>`;
    }).join('');
}

function findEntry(id, version) {
    return state.entries.find((e) => e.id === id && String(e.version) === String(version));
}

async function onPackAction(root, action, id, version) {
    const entry = findEntry(id, version);
    if (!entry) return;
    try {
        if (action === 'activate') {
            const cancelling = isSelected(entry);
            const r = cancelling ? await deactivatePack() : await activatePack(entry);
            if (!r.ok) { toast(`${cancelling ? '取消当前文风包失败' : '无法激活'}：${r.message ?? r.reason}`, 'error'); return; }
            await reloadState(root);
            if (cancelling) toast('已取消当前文风包');
            else if (isActive(entry)) toast(`当前文风包：${entry.name}`);
            else toast('已保存当前选择，资产暂不可用', 'warning');
        } else if (action === 'view') {
            const pack = await loadPack(entry);
            openPackViewer(pack, entry);
        } else if (action === 'delete') {
            if (!window.confirm(`删除文风包「${entry.name} v${entry.version}」？服务端文件会一并删除。`)) return;
            const r = await deletePack(entry);
            if (!r.ok) { toast(`删除失败：${r.error}`, 'error'); return; }
            await reloadState(root);
            toast(r.message ?? '已删除文风包', r.orphan ? 'warning' : 'info');
        }
    } catch (e) {
        toast(`${action} 失败：${e.message}`, 'error');
    }
}

async function readFileParts(fileList) {
    const parts = [];
    for (const file of fileList) parts.push({ name: file.name, text: await file.text() });
    return parts;
}

async function handleFiles(root, input, mode) {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    const report = root.querySelector('#stsp-import-report');
    setReport(report, '正在导入…', 'muted');
    try {
        const parts = await readFileParts(files);
        let result;
        if (mode === 'bundle' || (parts.length === 1 && /"\\$format"\\s*:\\s*"st-stylepack"/.test(parts[0].text))) {
            result = await importBundleText(parts[0].text, parts[0].name, { onConflict: state.config.io.importOnIdConflict });
        } else {
            result = await importLooseParts(parts, { onConflict: state.config.io.importOnIdConflict });
        }
        if (result.conflict) {
            const choice = await confirmDialog({
                title: '已存在同 id 同版本的文风包',
                message: `「${result.existing?.name ?? ''} v${result.existing?.version ?? ''}」已存在。请确认覆盖或取消导入。`,
                buttons: [
                    { label: '覆盖', value: 'overwrite', tone: 'danger' },
                    { label: '取消', value: 'cancel' },
                ],
            });
            if (!choice || choice === 'cancel') {
                if (result.token) await resolveImport(result.token, 'cancel');
                setReport(report, '已取消导入（未写入任何数据）', 'muted');
                return;
            }
            result = await resolveImport(result.token, choice);
        }
        renderImportReport(root, result);
        await reloadState(root);
    } catch (e) {
        setReport(report, `导入异常：${e.message}`, 'err');
    }
}

function setReport(report, text, tone = 'muted') {
    report.className = 'stsp-report';
    report.innerHTML = '';
    const p = document.createElement('div');
    p.className = `stsp-${tone}`;
    p.textContent = text;
    report.appendChild(p);
}

function addLine(parent, text, tone = '') {
    const d = document.createElement('div');
    if (tone) d.className = `stsp-${tone}`;
    d.textContent = text;
    parent.appendChild(d);
}

export function renderImportReport(root, result) {
    const report = root.querySelector('#stsp-import-report');
    report.className = 'stsp-report';
    report.innerHTML = '';
    const h = document.createElement('h4');
    if (result.ok) {
        h.className = 'stsp-ok';
        h.textContent = `导入成功：${result.entry.name} v${result.entry.version}${result.readOnly ? '（只读）' : ''}`;
    } else if (result.conflict) {
        h.className = 'stsp-warn';
        h.textContent = '检测到重复文风包';
    } else if (result.cancelled) {
        h.className = 'stsp-muted';
        h.textContent = '已取消导入（未写入任何数据）';
    } else {
        h.className = 'stsp-err';
        h.textContent = '导入失败';
    }
    report.appendChild(h);
    if (result.traceId) addLine(report, `trace ${result.traceId}`);
    if (result.ok) {
        addLine(report, `文件 ${result.entry.file} · ${fmtBytes(result.bytes ?? 0)}`);
        addLine(report, `技法 ${result.entry.counts.techniques} · 原文 ${result.entry.counts.samples} · 关联 ${result.entry.counts.links} · 证据 ${result.entry.counts.evidence}`);
    }
    for (const issue of [...(result.errors ?? []), ...(result.warnings ?? [])]) {
        const loc = [issue.file, issue.itemId, issue.line ? `第 ${issue.line} 行` : null].filter(Boolean).join(' / ');
        addLine(report, `${issue.code}${loc ? ` [${loc}]` : ''} ${issue.message}`, issue.level === 'E' ? 'err' : 'warn');
    }
}

function renderConfigForm(root) {
    const form = root.querySelector('#stsp-settings-form');
    form.innerHTML = '';
    for (const field of FIELDS) {
        const value = getPath(state.config, field.path);
        const wrap = el('div', 'stsp-field');
        const head = el('div', 'stsp-field-head');
        head.innerHTML = `<b>${esc(field.label)}</b><span class="stsp-muted">${esc(field.path)}</span>`;
        wrap.appendChild(head);
        let input;
        if (field.type === 'checkbox') {
            input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = Boolean(value);
            input.addEventListener('change', () => commitField(field, input.checked, root));
        } else if (field.type === 'select') {
            input = document.createElement('select');
            input.className = 'text_pole';
            for (const [val, label] of field.options) {
                const opt = document.createElement('option');
                opt.value = val;
                opt.textContent = label;
                if (String(value) === String(val)) opt.selected = true;
                input.appendChild(opt);
            }
            input.addEventListener('change', () => commitField(field, input.value, root));
        } else {
            input = document.createElement('input');
            input.type = 'number';
            input.className = 'text_pole';
            input.min = String(field.min ?? 0);
            input.max = String(field.max ?? 999);
            input.value = String(value ?? field.def);
            input.addEventListener('change', () => commitField(field, Number(input.value), root));
        }
        input.dataset.path = field.path;
        wrap.appendChild(input);
        wrap.appendChild(el('div', 'stsp-field-desc', field.desc));
        form.appendChild(wrap);
    }
    root.querySelector('#stsp-settings-meta').textContent = `生效值以左侧显示为准 · revision ${state.saveStatus?.baseRevision ?? '?'}`;
}

async function commitField(field, value, root) {
    const result = await setConfigField(field.path, value);
    state.config = result.effective ? getState().config : state.config;
    // Re-render the control with the EFFECTIVE value (validation/clamp).
    const input = root.querySelector(`#stsp-settings-form [data-path="${field.path}"]`);
    if (input) {
        if (input.type === 'checkbox') input.checked = Boolean(getPath(state.config, field.path));
        else input.value = String(getPath(state.config, field.path));
    }
    for (const issue of result.issues ?? []) toast(issue.message, 'warning');
    root.querySelector('#spst-missing')?.remove();
    renderSaveStatus(root, getState().status);
    root.querySelector('#stsp-settings-meta').textContent = `生效值以左侧显示为准 · revision ${getState().status.baseRevision}`;
}

export function currentState() { return state; }

export async function refreshUI() {
    const root = document.getElementById('stsp-root');
    if (!root) return;
    await reloadState(root);
    renderConfigForm(root);
    renderSaveStatus(root, getState().status);
}



