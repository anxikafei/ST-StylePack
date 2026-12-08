// SillyTavern capability probe. Only reads SillyTavern.getContext(); no internal imports.
export const MIN_CLIENT_VERSION = '1.19.1';

export function getStContext() {
    const ctx = window.SillyTavern?.getContext?.();
    if (!ctx) throw new Error('SillyTavern.getContext() 不可用');
    return ctx;
}

export async function probe() {
    const ctx = getStContext();
    const caps = {
        extensionSettings: Boolean(ctx.extensionSettings ?? ctx.extension_settings),
        saveSettings: typeof ctx.saveSettingsDebounced === 'function',
        requestHeaders: typeof ctx.getRequestHeaders === 'function',
        eventSource: Boolean(ctx.eventSource && (ctx.eventTypes ?? ctx.event_types)),
        tokenCount: typeof ctx.getTokenCountAsync === 'function',
        renderTemplate: typeof ctx.renderExtensionTemplateAsync === 'function',
        characters: Array.isArray(ctx.characters),
    };
    let version = null;
    try {
        const res = await fetch('/version');
        if (res.ok) version = (await res.json())?.pkgVersion ?? null;
    } catch { /* ignore */ }
    const warnings = [];
    for (const [key, ok] of Object.entries(caps)) {
        if (!ok) warnings.push({ code: 'SP-E903', message: `缺少能力：${key}` });
    }
    if (version && compareVersion(version, MIN_CLIENT_VERSION) < 0) {
        warnings.push({ code: 'SP-W901', message: `酒馆版本 ${version} 低于基线 ${MIN_CLIENT_VERSION}` });
    }
    return { version, caps, warnings };
}

export function compareVersion(a, b) {
    const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (d) return d;
    }
    return 0;
}

