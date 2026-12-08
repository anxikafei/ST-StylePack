import { renderStaticStyle, STATIC_STYLE_GUIDES } from '../../core/static-style.js';
import { loadActive } from '../import-service.js';
import { getActive, status as storeStatus } from '../store/config-store.js';
import { getStContext, MIN_CLIENT_VERSION, probe } from './compat.js';
import { injectionSettingsChanged, noteStyleAssembly, noteStylePreparation } from './injection-status.js';

// SillyTavern 1.19.1 public/script.js:484-498 and public/scripts/openai.js:810-875.
const IN_CHAT = 1;
const SYSTEM = 0;
const DEPTH = 1;
const KEYS = {
    core: 'stsp.a1.01-core',
    tech: 'stsp.a1.02-tech',
    samples: 'stsp.a1.03-samples',
    control: 'stsp.a1.04-control',
};
const slots = Object.fromEntries(Object.entries(STATIC_STYLE_GUIDES).map(([id, guide]) => [id, { enabled: true, guide, ids: [], selection: null }]));

let enabled = false;
let pendingEnable = null;
let detach = null;
let turn = null;
let staged = null;
let markerPrefix;
let markers;
let sequence = 0;

function setPrompt(ctx, key, value) {
    ctx.setExtensionPrompt(key, value, IN_CHAT, DEPTH, false, SYSTEM);
}

function clearTurn(ctx = getStContext()) {
    turn = null;
    staged = null;
    for (const key of Object.values(KEYS)) {
        if (ctx.extensionPrompts[key]?.value) setPrompt(ctx, key, '');
    }
}

function sameSelection(a, b) {
    return Boolean(a && b && a.id === b.id && a.version === b.version && a.contentHash === b.contentHash);
}

function acceptsInjection(ctx) {
    return enabled && ctx.mainApi === 'openai' && !ctx.groupId && Boolean(ctx.chatId)
        && !ctx.extensionSettings.disabledExtensions.includes('third-party/ST-StylePack');
}

function afterCommands(type, options, dryRun) {
    const ctx = getStContext();
    clearTurn(ctx);
    if (!dryRun && !options?.automatic_trigger && !options?.quiet_prompt && !options?.signal?.aborted
        && ['normal', 'regenerate'].includes(type) && acceptsInjection(ctx)) {
        turn = { chatId: ctx.chatId, signal: options?.signal };
    }
}

async function afterCombine({ dryRun }) {
    const current = turn;
    const ctx = getStContext();
    const { stale, uncertain } = storeStatus();
    if (!current || dryRun || stale || uncertain || !getActive() || !acceptsInjection(ctx)
        || ctx.chatId !== current.chatId || !ctx.chat.at(-1)?.is_user || current.signal?.aborted) return;
    if (!Object.values(slots).some((slot) => slot.enabled)) {
        noteStylePreparation({ problem: 'off' });
        return;
    }

    try {
        const timeout = AbortSignal.timeout(5000);
        const signal = current.signal ? AbortSignal.any([current.signal, timeout]) : timeout;
        const result = await Promise.race([
            loadActive({ signal }),
            new Promise((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true })),
        ]);
        if (turn !== current || signal.aborted) {
            if (turn === current && timeout.aborted && !current.signal?.aborted) noteStylePreparation({ problem: 'timeout' });
            return;
        }
        if (!result?.pack) {
            noteStylePreparation({ problem: result?.reason ?? 'missing' });
            console.warn('[STSP A1] 当前选择的文风包无法读取或校验，本次照常生成。');
            return;
        }

        const live = getStContext();
        if (!acceptsInjection(live) || live.chatId !== current.chatId || !sameSelection(result.active, getActive())) return;
        const scoped = Object.fromEntries(Object.entries(slots).map(([id, slot]) => [id, {
            ...slot, ids: sameSelection(slot.selection, result.active) ? slot.ids : [],
        }]));
        const plan = renderStaticStyle(result.pack, scoped);
        const parts = Object.entries(plan).filter(([, slot]) => slot.text);
        if (!parts.length) {
            noteStylePreparation({ plan, text: '' });
            return;
        }

        const id = String(++sequence);
        const begin = `${markerPrefix}:${id}:begin]`;
        const end = `${markerPrefix}:${id}:end]`;
        staged = { id, selection: result.active, text: parts.map(([, slot]) => slot.text).join('\n') };
        for (const [index, [slot, { text }]] of parts.entries()) {
            // Protect literals during ST's two macro passes. The model receives the original text below.
            const literal = text.replaceAll('{', '｛').replaceAll('}', '｝').replaceAll('<', '＜');
            const start = index === 0 ? `${begin}\n` : '';
            const finish = index === parts.length - 1 ? `\n${end}` : '';
            setPrompt(live, KEYS[slot], start + literal + finish);
        }
        noteStylePreparation({ plan, text: staged.text });
    } catch {
        clearTurn();
        noteStylePreparation({ problem: 'preparation' });
        console.warn('[STSP A1] 文风注入准备失败，本次照常生成。');
    }
}

function promptReady({ chat, dryRun }) {
    const ctx = getStContext();
    const candidate = staged;
    const current = turn;
    clearTurn(ctx);
    if (!Array.isArray(chat)) return;

    let matched = false;
    for (let index = chat.length - 1; index >= 0; index--) {
        const message = chat[index];
        if (message.role !== 'system' || typeof message.content !== 'string') continue;
        const content = message.content.replace(markers, (_block, before, id, after) => {
            if (id === candidate?.id) matched = true;
            return before && after ? '\n' : '';
        });
        if (content === message.content) continue;
        if (content) chat[index] = { ...message, content };
        else chat.splice(index, 1);
    }

    if (matched && !dryRun && acceptsInjection(ctx) && current?.chatId === ctx.chatId
        && !current.signal?.aborted && sameSelection(candidate.selection, getActive())) {
        // The host already accounted for the block and kept the latest user message ahead of it in budget order.
        // Put the literal block after the ordered preset, including Post-History Instructions.
        const message = { role: 'system', content: candidate.text };
        chat.push(message);
        noteStyleAssembly(message);
    } else if (candidate && current && !dryRun && !matched) {
        noteStyleAssembly(null);
    }
}

export async function enable() {
    if (enabled) return;
    const request = {};
    pendingEnable = request;
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)) {
        throw new Error('A1 仅在本机隔离酒馆启用');
    }
    if ((await probe()).version !== MIN_CLIENT_VERSION) throw new Error(`A1 需要 SillyTavern ${MIN_CLIENT_VERSION}`);
    if (pendingEnable !== request) return;
    const ctx = getStContext();
    if (ctx.mainApi !== 'openai') throw new Error('请先选择聊天补全');
    if (!detach) {
        const listeners = {
            GENERATION_AFTER_COMMANDS: afterCommands,
            GENERATE_AFTER_COMBINE_PROMPTS: afterCombine,
            CHAT_COMPLETION_PROMPT_READY: promptReady,
            GENERATION_ENDED: () => clearTurn(),
            GENERATION_STOPPED: () => clearTurn(),
            CHAT_CHANGED: () => clearTurn(),
        };
        const { eventSource, eventTypes } = ctx;
        if (!ctx.extensionPrompts || typeof ctx.setExtensionPrompt !== 'function'
            || !eventSource?.on || !eventSource?.removeListener || !Object.keys(listeners).every((name) => eventTypes?.[name])) {
            throw new Error('酒馆缺少 A1 注入所需的事件或 API');
        }
        const nonce = crypto.randomUUID();
        markerPrefix = `[stsp-a1:${nonce}`;
        markers = new RegExp(`(\\n?)\\[stsp-a1:${nonce}:(\\d+):begin\\]\\n[\\s\\S]*?\\n\\[stsp-a1:${nonce}:\\2:end\\](\\n?)`, 'g');
        for (const [name, fn] of Object.entries(listeners)) eventSource.on(eventTypes[name], fn);
        detach = () => {
            for (const [name, fn] of Object.entries(listeners)) eventSource.removeListener(eventTypes[name], fn);
            detach = null;
        };
    }
    enabled = true;
    injectionSettingsChanged(enabled);
}

export function disable() {
    pendingEnable = null;
    enabled = false;
    if (detach) clearTurn();
    injectionSettingsChanged(enabled);
    // Keep the page listener able to remove a block already copied by the host during prompt assembly.
}

export function onPageHide() {
    disable();
    detach?.();
}

export function setSlot(id, { enabled: active, guide, ids } = {}) {
    if (!Object.hasOwn(slots, id)) throw new Error(`未知的文风槽位：${id}`);
    if (active !== undefined && typeof active !== 'boolean') throw new TypeError('enabled 必须为布尔值');
    if (guide !== undefined && guide !== null && typeof guide !== 'string') throw new TypeError('guide 必须为文本或 null');
    if (ids !== undefined && (!['tech', 'samples'].includes(id) || !Array.isArray(ids) || ids.some((item) => typeof item !== 'string' || !item.trim()))) {
        throw new TypeError('只有 tech 和 samples 可用 ids 指定条目，格式为非空 ID 的数组');
    }
    const selection = ids?.length ? getActive() : null;
    if (ids?.length && !selection) throw new Error('请先设为当前文风包，再指定条目 ID');

    const slot = slots[id];
    if (active !== undefined) slot.enabled = active;
    if (guide !== undefined) slot.guide = guide === null ? STATIC_STYLE_GUIDES[id] : guide.trim();
    if (ids !== undefined) Object.assign(slot, { ids: [...new Set(ids)], selection });
    if (detach) clearTurn();
    injectionSettingsChanged(enabled);
}

export function settings() {
    return { enabled, slots: structuredClone(slots) };
}
