// ST-StylePack entry for the isolated A1.1 experiment.
import { getStContext, probe } from './src/adapter/st/compat.js';
import * as service from './src/adapter/import-service.js';
import * as logStore from './src/adapter/store/log-store.js';
import { enable, disable, onPageHide, setSlot, settings } from './src/adapter/st/static-injection.js';
import { mount } from './src/ui/settings.js';
import { mountInjectionStatus } from './src/ui/injection-status.js';
import { downloadText } from './src/adapter/st/context.js';

export const VERSION = '0.1.1-a1.1';

let mounted = false;

export function onActivate() {
    return true;
}

export function onDisable() {
    disable();
    return true;
}

window.addEventListener('pagehide', onPageHide);

async function initialize() {
    if (mounted) return;
    const ctx = getStContext();
    if (typeof ctx.renderExtensionTemplateAsync !== 'function') {
        console.error('[STSP][SP-E903] renderExtensionTemplateAsync 不可用，无法挂载设置页');
        return;
    }
    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host) {
        console.error('[STSP][SP-E903] 未找到扩展设置容器');
        return;
    }
    let html = null;
    for (const folder of ['third-party/ST-StylePack', 'ST-StylePack']) {
        try { html = await ctx.renderExtensionTemplateAsync(folder, 'settings'); break; } catch (e) { console.warn('[STSP] template folder failed:', folder, e?.message ?? e); }
    }
    if (!html) { console.error('[STSP][SP-E903] 设置模板加载失败'); return; }
    host.insertAdjacentHTML('beforeend', html);
    const root = document.getElementById('stsp-root');
    if (!root) {
        console.error('[STSP][SP-E903] 设置模板未渲染出 #stsp-root');
        return;
    }
    await service.initService();
    await mount(root);
    mounted = true;
    try { mountInjectionStatus(root); } catch { /* Asset management and A1 can run without the panel. */ }
    console.info(`[STSP] ST-StylePack ${VERSION} 已加载`);
}

globalThis.STStylePack = {
    version: VERSION,
    probe,
    a1: { enable, disable, setSlot, settings },
    // lifecycle / state
    init: () => service.initService(),
    state: () => service.getState(),
    status: () => service.getState().status,
    setField: (path, value) => service.setConfigField(path, value),
    saveNow: () => service.saveNow(),
    refreshHead: () => service.refreshStateHead(),
    listOrphans: () => service.listOrphanFiles(),
    recoverOrphan: (orphan) => service.recoverOrphan(orphan),
    recover: () => service.recoverState(),
    resolveConflict: (mode) => service.resolveSaveConflict(mode),
    onStatus: (fn) => service.subscribeStatus(fn),
    // import
    importParts: (parts, opts) => service.importLooseParts(parts, opts),
    importBundleText: (text, name, opts) => service.importBundleText(text, name, opts),
    resolveImport: (token, action) => service.resolveImport(token, action),
    previewImport: (token) => service.previewImport(token),
    importArchiveText: (text, opts) => service.importArchiveText(text, opts),
    // packs
    listPacks: () => service.listPackEntries(),
    verifyAll: () => service.verifyAll(),
    refreshMissing: () => service.refreshMissing(),
    loadPack: (ref) => service.loadPack(ref),
    loadActive: () => service.loadActive(),
    activatePack: (ref) => service.activatePack(ref),
    deactivatePack: () => service.deactivatePack(),
    deletePack: (entry) => service.deletePack(entry),
    // export
    exportPackText: (entry, opts) => service.exportPackText(entry, opts),
    exportArchive: (profile, opts) => service.exportArchive(profile, opts),
    buildArchive: (profile, opts) => service.exportArchive(profile, opts),
    // logs
    listRuns: (n) => logStore.listRuns(n),
    listEvents: (traceId, n) => logStore.listEvents(traceId, n),
    logCounts: () => logStore.counts(),
    exportLogs: () => logStore.exportAll(),
    __testTrace: (code, data) => { const t = service.logger.startTrace('index', 'test'); t.info(code, 'test', 'test event', data); return t.commit({ result: 'test' }); },
    ui: {
        downloadText,
        refresh: async () => { const { refreshUI } = await import('./src/ui/settings.js'); await refreshUI(); return service.verifyAll(); },
    },
};

jQuery(async () => {
    try {
        const ctx = getStContext();
        if (ctx.eventTypes?.APP_READY && ctx.eventSource) {
            ctx.eventSource.once?.(ctx.eventTypes.APP_READY, () => initialize().catch((e) => console.error('[STSP]', e)));
        }
        await initialize().catch((e) => console.error('[STSP] init failed', e));
    } catch (e) {
        console.error('[STSP] bootstrap failed', e);
    }
});



