function findBlock(text, block, from = 0) {
    if (!block) return -1;
    for (let start = text.indexOf(block, from); start !== -1; start = text.indexOf(block, start + 1)) {
        const end = start + block.length;
        if ((start === 0 || text[start - 1] === '\n') && (end === text.length || text[end] === '\n')) return start;
    }
    return -1;
}

function countItems(items, texts) {
    const offsets = texts.map(() => new Map());
    let count = 0;
    for (const item of items) {
        for (const [index, text] of texts.entries()) {
            const start = findBlock(text, item, offsets[index].get(item) ?? 0);
            if (start === -1) continue;
            offsets[index].set(item, start + item.length);
            count++;
            break;
        }
    }
    return count;
}

export function checkStaticStyle(plan, text, messages, inserted, assembledMessages) {
    const slots = {};
    const counts = { tech: 0, samples: 0 };
    const expected = Object.values(plan).filter((slot) => slot.text);
    // 1.19.1 preserves message identity for the isolated Custom Chat Completion path.
    // Also recognize replacements that carry an A1 heading. Ignore unchanged preset and chat messages.
    const texts = messages.filter((message) => message?.role === 'system' && typeof message.content === 'string'
        && (message === inserted || (!assembledMessages.has(message)
            && expected.some(({ heading }) => findBlock(message.content, heading) !== -1))))
        .map(({ content }) => content);
    const exact = texts.includes(text);
    for (const [id, slot] of Object.entries(plan)) {
        if (!slot.text) {
            slots[id] = slot.skipped;
            continue;
        }
        const complete = exact || texts.some((content) => findBlock(content, slot.text) !== -1);
        const count = complete ? slot.items.length : countItems(slot.items, texts);
        const present = count > 0 || texts.some((content) => findBlock(content, slot.heading) !== -1);
        slots[id] = complete ? 'complete' : present ? 'partial' : 'missing';
        if (Object.hasOwn(counts, id)) counts[id] = count;
    }
    const observed = Object.values(slots);
    const present = observed.some((slot) => slot === 'complete' || slot === 'partial');
    const incomplete = observed.some((slot) => slot === 'missing' || slot === 'partial');
    const status = !present ? 'missing' : incomplete ? 'partial' : 'complete';
    const encoder = new TextEncoder();
    const bytes = present ? (exact ? [text] : texts).reduce((total, content) => total + encoder.encode(content).byteLength, 0) : 0;
    return { status, slots, counts, bytes };
}
