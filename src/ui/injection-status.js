import { observeInjectionStatus } from '../adapter/st/injection-status.js';
import { fmtBytes, fmtTime } from './format.js';

const statuses = {
    initial: ['尚未生成', ''],
    disabled: ['注入已关闭', ''],
    invalid: ['无有效文风包', 'stsp-warn'],
    waiting: ['等待请求验证', ''],
    complete: ['已完整注入', 'stsp-ok'],
    partial: ['部分注入', 'stsp-warn'],
    missing: ['文风内容未进入请求', 'stsp-err'],
    error: ['注入异常', 'stsp-err'],
    unknown: ['无法确认', 'stsp-warn'],
    empty: ['本轮无文风内容待注入', ''],
};
const slotStatuses = {
    complete: ['已注入', 'stsp-ok'], partial: ['不完整', 'stsp-warn'], missing: ['缺失', 'stsp-err'],
    off: ['关闭', ''], empty: ['未选素材', ''], skipped: ['未注入', ''], unknown: ['无法确认', 'stsp-warn'],
};

const packLabel = ({ name, version }) => version ? `${name ?? '已选包'} · v${version}` : '未设定';

export function mountInjectionStatus(root) {
    const panel = root.querySelector('#stsp-injection');
    if (!panel) return;
    const fields = Object.fromEntries([...panel.querySelectorAll('[data-injection]')].map((el) => [el.dataset.injection, el]));

    const setStatus = (el, [label, color], base = '') => {
        if (el.textContent !== label) el.textContent = label;
        el.className = [base, color].filter(Boolean).join(' ');
    };
    const setOptional = (el, text) => {
        el.textContent = text;
        el.hidden = !text;
    };

    const refresh = observeInjectionStatus(({ current, status, recent, sameConfig, note }) => {
        setStatus(fields.current, statuses[status], 'stsp-badge');
        fields.pack.textContent = packLabel(current);
        fields.switch.textContent = current.enabled ? '开启' : '关闭';
        setOptional(fields['configuration-note'], sameConfig && note === recent?.reason ? '' : note);
        setStatus(fields.result, statuses[recent?.status ?? 'initial']);
        setOptional(fields['previous-config'], recent && !sameConfig
            ? `先前配置 · ${packLabel(recent)} · 总开关${recent.enabled ? '开启' : '关闭'}` : '');
        setOptional(fields.time, recent ? fmtTime(recent.at) : '');
        fields.time.dateTime = recent ? new Date(recent.at).toISOString() : '';
        setOptional(fields.reason, recent?.reason ?? '');
        fields.measurements.hidden = !recent;
        if (!recent) return;

        for (const [slot, value] of Object.entries(recent.slots)) setStatus(fields[slot], slotStatuses[value]);
        if (recent.slots.control === 'empty') fields.control.textContent = '提示词为空';
        fields.counts.textContent = recent.counts ? `${recent.counts.tech} 条 / ${recent.counts.samples} 段` : '—';
        fields.size.textContent = recent.bytes === null ? '—' : `${fmtBytes(recent.bytes)}${recent.bytes >= 1024 ? `（${recent.bytes} B）` : ''}`;
    });
    if (refresh) panel.addEventListener('toggle', refresh);
}
