// Thin wrappers around the SillyTavern context that the rest of the plugin uses.
import { getStContext } from './compat.js';

export function ctx() {
    return getStContext();
}

export function settingsNamespace(name) {
    const c = ctx();
    const store = c.extensionSettings ?? c.extension_settings;
    if (!store) throw new Error('extensionSettings 不可用');
    if (!store[name]) store[name] = {};
    return store[name];
}


export function headers(extra = {}) {
    const c = ctx();
    const base = typeof c.getRequestHeaders === 'function' ? c.getRequestHeaders() : { 'Content-Type': 'application/json' };
    return { ...base, ...extra };
}

export async function apiPost(path, body) {
    const res = await fetch(path, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
    return res;
}

export async function apiGetJson(path) {
    const res = await fetch(path, { headers: headers() });
    if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
    return res.json();
}

export function downloadText(text, fileName, mime = 'application/json') {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}



