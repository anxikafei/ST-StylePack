import { el } from './format.js';

let overlay = null;

function ensureOverlay() {
    if (overlay && document.body.contains(overlay)) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'stsp stsp-modal is-hidden';
    overlay.id = 'stsp-modal-overlay';
    overlay.innerHTML = `
      <div class="stsp-modal-backdrop" data-close="1"></div>
      <div class="stsp-modal-body" role="dialog" aria-modal="true">
        <div class="stsp-modal-head">
          <b id="stsp-modal-title">文风包</b>
          <button type="button" class="menu_button" id="stsp-modal-close">关闭</button>
        </div>
        <div class="stsp-modal-tabs" id="stsp-modal-tabs"></div>
        <div id="stsp-modal-content" class="stsp-modal-content"></div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('[data-close]').addEventListener('click', closeModal);
    overlay.querySelector('#stsp-modal-close').addEventListener('click', closeModal);
    return overlay;
}

export function openModal({ title, tabs, footer = null }) {
    const root = ensureOverlay();
    root.querySelector('#stsp-modal-title').textContent = title;
    const tabsBar = root.querySelector('#stsp-modal-tabs');
    const content = root.querySelector('#stsp-modal-content');
    tabsBar.innerHTML = '';
    content.innerHTML = '';
    let active = tabs[0]?.id ?? null;

    const render = () => {
        tabsBar.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === active));
        content.innerHTML = '';
        const tab = tabs.find((t) => t.id === active);
        if (tab) tab.render(content);
        if (footer && tab) {
            const box = el('div', 'stsp-modal-footer');
            footer(box);
            content.appendChild(box);
        }
    };

    for (const tab of tabs) {
        const btn = el('button', 'stsp-tab', tab.label);
        btn.type = 'button';
        btn.dataset.tab = tab.id;
        btn.addEventListener('click', () => { active = tab.id; render(); });
        tabsBar.appendChild(btn);
    }
    root.classList.remove('is-hidden');
    document.body.classList.add('stsp-modal-open');
    render();
}

export function closeModal() {
    if (!overlay) return;
    overlay.classList.add('is-hidden');
    document.body.classList.remove('stsp-modal-open');
}

export function isModalOpen() {
    return Boolean(overlay && !overlay.classList.contains('is-hidden'));
}

export function confirmDialog({ title, message, buttons }) {
    return new Promise((resolve) => {
        const root = ensureOverlay();
        root.querySelector('#stsp-modal-title').textContent = title;
        const tabsBar = root.querySelector('#stsp-modal-tabs');
        const content = root.querySelector('#stsp-modal-content');
        tabsBar.innerHTML = '';
        content.innerHTML = '';
        const p = el('p', 'stsp-confirm-text', message);
        const row = el('div', 'stsp-confirm-actions');
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            closeModal();
            resolve(value);
        };
        for (const btn of buttons) {
            const b = el('button', `menu_button ${btn.tone === 'danger' ? 'stsp-danger' : ''}`, btn.label);
            b.type = 'button';
            b.addEventListener('click', () => finish(btn.value));
            row.appendChild(b);
        }
        content.append(p, row);
        root.classList.remove('is-hidden');
        document.body.classList.add('stsp-modal-open');
        root.querySelector('[data-close]').onclick = () => finish(null);
        root.querySelector('#stsp-modal-close').onclick = () => finish(null);
    });
}
