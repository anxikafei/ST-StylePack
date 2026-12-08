// Pack file I/O via the SillyTavern files API. No settings writes here.
import { headers } from '../st/context.js';

export const NS = 'STStylePack';
export const FILES_PREFIX = 'user/files/';

/** Read-only access to the pre-V0.1.0 settings namespace (migration source only). */
export function getLegacyNamespace() {
    try {
        const c = window.SillyTavern?.getContext?.();
        const store = c?.extensionSettings ?? c?.extension_settings;
        return store?.[NS] ?? null;
    } catch {
        return null;
    }
}

function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return btoa(binary);
}

export async function writePackFile(fileName, text) {
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ name: fileName, data: toBase64(text) }),
    });
    if (!res.ok) throw new Error(`写入包文件失败（HTTP ${res.status}）：${await res.text().catch(() => '')}`);
    return res.json().catch(() => ({}));
}

export async function readOptionalPackFile(fileName, signal) {
    const res = await fetch(`/${FILES_PREFIX}${encodeURIComponent(fileName)}`, { headers: headers(), cache: 'no-store', signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`读取包文件失败（HTTP ${res.status}）：${fileName}`);
    return res.text();
}

export async function readPackFile(fileName, signal) {
    const text = await readOptionalPackFile(fileName, signal);
    if (text === null) throw new Error(`读取包文件失败（HTTP 404）：${fileName}`);
    return text;
}

export async function deletePackFile(fileName, { allowMissing = false } = {}) {
    const res = await fetch('/api/files/delete', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ path: `${FILES_PREFIX}${fileName}` }),
    });
    if (!res.ok && !(allowMissing && res.status === 404)) {
        throw new Error(`删除包文件失败（HTTP ${res.status}）`);
    }
}

export async function verifyPackFiles(fileNames) {
    if (!fileNames.length) return {};
    const res = await fetch('/api/files/verify', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ urls: fileNames.map((f) => `${FILES_PREFIX}${f}`) }),
    });
    if (!res.ok) throw new Error(`校验包文件失败（HTTP ${res.status}）`);
    return res.json();
}

export async function fileExists(fileName) {
    const result = await verifyPackFiles([fileName]);
    return result[`${FILES_PREFIX}${fileName}`] !== false;
}
