export function esc(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== '') node.textContent = text;
    return node;
}

export function badge(text, tone = '') {
    return `<span class="stsp-badge ${tone}">${esc(text)}</span>`;
}

export function fmtBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1048576).toFixed(1)} MB`;
}

export function fmtTime(ts) {
    try {
        return new Date(ts).toLocaleString('zh-CN', { hour12: false });
    } catch {
        return String(ts);
    }
}

export function tagList(tags, max = 12) {
    const list = (tags ?? []).slice(0, max).map((t) => `<span class="stsp-tag">${esc(t)}</span>`).join('');
    const more = (tags ?? []).length > max ? `<span class="stsp-tag">+${tags.length - max}</span>` : '';
    return list + more;
}

export function section(title, html) {
    return `<div class="stsp-item"><h5>${esc(title)}</h5>${html}</div>`;
}

export function kvTable(rows) {
    return `<table class="stsp-table"><tbody>${rows.map(([k, v]) => `<tr><th style="width:180px">${esc(k)}</th><td>${v}</td></tr>`).join('')}</tbody></table>`;
}
