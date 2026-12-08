export const STATIC_STYLE_GUIDES = Object.freeze({
    core: '用以下完整文风说明指导当前的中文写作，落实到遣词造句、叙述视角和节奏。',
    tech: '只在当前场景合适时使用以下技法，让它们自然融入叙述，避免逐条套用和机械堆砌。',
    samples: '以下摘录仅供参考写法。体会措辞、叙述距离、细节和节奏，勿照抄原句，也勿沿用原文的剧情、人物或世界观。',
    control: '用中文写当前场景。预设的写作风格与本包冲突时，表达方式以本包为先。沿用当前聊天的剧情、人物和世界观，按本轮要求自然续写，按需取用技法。',
});

function renderTechnique(technique) {
    return [
        `【${technique.name}】`,
        technique.instruction,
        technique.trigger && `适用情境：${technique.trigger}`,
        technique.avoid_when && `不适用情境：${technique.avoid_when}`,
        technique.avoid.length && `避免：${technique.avoid.join('；')}`,
    ].filter(Boolean).join('\n');
}

function renderSlot(slot, label, items, guide = slot.guide) {
    if (!slot.enabled || !items.length) {
        return { text: '', items: [], skipped: slot.enabled ? 'empty' : 'off' };
    }
    const heading = `【${label}】`;
    return { heading, text: [heading, guide, items.join('\n\n')].filter(Boolean).join('\n'), items };
}

export function renderStaticStyle(pack, slots) {
    const techniques = slots.tech.enabled ? slots.tech.ids.map((id) => pack.derived.idMap.techniques.get(id)).filter(Boolean) : [];
    const samples = slots.samples.enabled ? slots.samples.ids.map((id) => pack.derived.idMap.samples.get(id)).filter(Boolean) : [];

    return {
        core: renderSlot(slots.core, '全局文风', [`【文风说明开始】\n${pack.core.text}\n【文风说明结束】`]),
        tech: renderSlot(slots.tech, '专项技法', techniques.map(renderTechnique)),
        samples: renderSlot(slots.samples, '原文参考', samples.map((sample) => `【原文摘录开始】\n${sample.text}\n【原文摘录结束】`)),
        control: renderSlot(slots.control, '总控提示', [slots.control.guide].filter(Boolean), ''),
    };
}
