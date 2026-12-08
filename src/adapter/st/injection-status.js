import { checkStaticStyle } from '../../core/static-style-check.js';
import { STATIC_STYLE_GUIDES } from '../../core/static-style.js';
import { getActive, listPacks, onStatus, status as storeStatus } from '../store/config-store.js';
import { getStContext } from './compat.js';

const slotIds = Object.keys(STATIC_STYLE_GUIDES);
const problems = {
    missing: '当前文风包不在索引中。',
    readonly: '当前实验需要可用的完整中文包。',
    integrity: '文风包未通过完整性校验。',
    unreadable: '无法读取或校验文风资产。',
    timeout: '读取文风资产超时。',
    preparation: '准备文风内容时发生异常。',
};

let enabled = false;
let edits = 0;
let config;
let pending;
let recent;
let unconfirmedRevision;
let available = false;
let render;
let frame = null;

function readConfiguration() {
    const { chatId, mainApi, groupId, chatCompletionSettings: settings } = getStContext();
    const active = getActive();
    const entry = active && listPacks().find(({ id, version }) => id === active.id && version === active.version);
    const { stale, uncertain } = storeStatus();
    const reason = !active ? '尚未设定当前文风包。' : stale || uncertain ? '当前包选择需要重新确认。'
        : !entry ? problems.missing : entry.readOnly || entry.redacted ? problems.readonly : '';
    const key = JSON.stringify([edits, chatId, active?.id, active?.version, active?.contentHash, entry?.payloadHash, entry?.name, reason,
        mainApi, groupId, settings?.chat_completion_source, settings?.preset_settings_openai, settings?.openai_max_context,
        settings?.openai_max_tokens, settings?.squash_system_messages, settings?.custom_prompt_post_processing]);
    if (key !== config?.key) {
        config = { key, revision: (config?.revision ?? 0) + 1, enabled, name: entry?.name, version: active?.version, reason,
            applicable: mainApi === 'openai' && !groupId && Boolean(chatId) };
    }
    return config;
}

function scheduleRender() {
    if (!render || frame !== null) return;
    try {
        frame = requestAnimationFrame(() => {
            frame = null;
            try {
                const current = readConfiguration();
                const sameConfig = recent?.revision === current.revision;
                const status = !current.enabled ? 'disabled' : current.reason ? 'invalid'
                    : !available || !current.applicable || unconfirmedRevision === current.revision ? 'unknown'
                        : sameConfig ? recent.status : 'waiting';
                const note = !enabled ? '' : current.reason || (!available ? '酒馆的出站请求观察事件不可用。'
                    : !current.applicable ? '请选择单角色聊天和聊天补全。'
                        : unconfirmedRevision === current.revision ? '未观察到可核对的出站请求。' : '');
                render({ current, status, recent, sameConfig, note });
            } catch { /* A panel error must stay outside the generation flow. */ }
        });
    } catch { /* The page may be unloading. */ }
}

export function injectionSettingsChanged(value) {
    enabled = value;
    edits++;
    scheduleRender();
}

export function noteStylePreparation(prepared) {
    if (pending?.enabled) pending.prepared = prepared;
}

export function noteStyleAssembly(inserted) {
    if (!pending?.prepared?.text) return;
    pending.assemblyMissing = !inserted;
    pending.inserted = inserted;
}

function begin(type, options, dryRun) {
    pending = null;
    const ctx = getStContext();
    if (dryRun || options?.automatic_trigger || options?.quiet_prompt || options?.signal?.aborted
        || !['normal', 'regenerate'].includes(type) || ctx.mainApi !== 'openai' || ctx.groupId || !ctx.chatId
        || ctx.extensionSettings.disabledExtensions.includes('third-party/ST-StylePack')) return;
    const { revision, name, version, reason } = readConfiguration();
    pending = { type, chatId: ctx.chatId, signal: options?.signal, revision, name, version, enabled, packProblem: reason };
}

function skipped(status, reason = '', slotStatus = 'skipped') {
    return { status, reason, slots: Object.fromEntries(slotIds.map((id) => [id, slotStatus])),
        counts: status === 'unknown' ? null : { tech: 0, samples: 0 }, bytes: status === 'unknown' ? null : 0 };
}

function summarize(turn, messages) {
    // The host filters its array but retains the original message objects in the A1 path.
    if (!Array.isArray(messages) || !messages.some((message) => turn.assembledMessages.has(message))) {
        return skipped('unknown', '无法将出站消息与本轮生成对应。', 'unknown');
    }
    if (turn.revision !== readConfiguration().revision) {
        return skipped('unknown', '请求组装期间文风配置有变动。', 'unknown');
    }
    if (!turn.enabled) return skipped('disabled', '', 'off');
    if (turn.packProblem) return skipped('invalid', turn.packProblem);
    const { plan, text, problem } = turn.prepared ?? {};
    if (problem === 'off') return skipped('empty', '本轮四个槽位均已关闭。', 'off');
    if (problem) return skipped(['missing', 'readonly'].includes(problem) ? 'invalid' : 'error', problems[problem]);
    if (!plan) return skipped('unknown', '未取得本轮文风的组装结果。', 'unknown');
    if (!text) return { ...skipped('empty'), slots: Object.fromEntries(Object.entries(plan).map(([id, slot]) => [id, slot.skipped])) };

    const result = checkStaticStyle(plan, text, messages, turn.inserted, turn.assembledMessages);
    if (result.status === 'missing' && turn.assemblyMissing) {
        result.reason = '宿主组装时未保留完整文风块，原因未知。';
    } else if (result.status === 'missing') {
        result.reason = '出站消息缺少预期文风，原因未知。';
    } else if (result.status === 'partial') {
        result.reason = '出站消息中的文风内容不完整，原因未知。';
    }
    return result;
}

function requestReady({ type, messages } = {}) {
    const turn = pending;
    if (!turn?.assembledMessages || turn.type !== type) return;
    pending = null;
    if (turn.signal?.aborted || turn.chatId !== getStContext().chatId) return;
    const at = Date.now();
    let result;
    try { result = summarize(turn, messages); }
    catch { result = skipped('unknown', '核对出站消息时发生异常。', 'unknown'); }
    const { revision, name, version, enabled: requestEnabled } = turn;
    recent = { at, revision, name, version, enabled: requestEnabled, ...result };
    unconfirmedRevision = null;
    scheduleRender();
}

function finish(unobserved = false) {
    if (unobserved && pending?.assembledMessages) unconfirmedRevision = pending.revision;
    pending = null;
    scheduleRender();
}

export function observeInjectionStatus(draw) {
    if (render) return;
    render = draw;
    const guarded = (listener) => (...args) => {
        try { listener(...args); }
        catch { finish(true); }
    };
    try {
        const { eventSource, eventTypes } = getStContext();
        const observeRequest = guarded(requestReady);
        const listeners = {
            GENERATION_AFTER_COMMANDS: begin,
            CHAT_COMPLETION_PROMPT_READY: ({ chat, dryRun }) => {
                if (!pending || dryRun || !Array.isArray(chat)) return;
                const ctx = getStContext();
                if (pending.chatId !== ctx.chatId || !ctx.chat.at(-1)?.is_user || pending.signal?.aborted) return;
                pending.assembledMessages = new WeakSet(chat.filter((message) => message && typeof message === 'object'));
                // sendOpenAIRequest awaits this event, then immediately serializes the same payload for fetch.
                eventSource.makeLast(eventTypes.CHAT_COMPLETION_SETTINGS_READY, observeRequest);
            },
            GENERATION_ENDED: () => finish(true),
            GENERATION_STOPPED: () => finish(),
            CHAT_CHANGED: () => { finish(); readConfiguration(); },
        };
        if (typeof eventSource?.makeLast === 'function' && typeof eventSource?.on === 'function'
            && [...Object.keys(listeners), 'CHAT_COMPLETION_SETTINGS_READY'].every((event) => eventTypes?.[event])) {
            for (const [event, listener] of Object.entries(listeners)) eventSource.on(eventTypes[event], guarded(listener));
            for (const event of ['SETTINGS_UPDATED', 'MAIN_API_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED']) {
                if (eventTypes[event]) eventSource.on(eventTypes[event], guarded(() => { readConfiguration(); scheduleRender(); }));
            }
            for (const event of ['OAI_PRESET_CHANGED_AFTER', 'CHATCOMPLETION_MODEL_CHANGED']) {
                if (eventTypes[event]) eventSource.on(eventTypes[event], () => injectionSettingsChanged(enabled));
            }
            available = true;
        }
    } catch { /* The panel can still show configuration without the request observation API. */ }

    onStatus(() => { readConfiguration(); scheduleRender(); });
    window.addEventListener('pagehide', () => {
        recent = null;
        unconfirmedRevision = null;
        finish();
    });
    scheduleRender();
    return scheduleRender;
}
