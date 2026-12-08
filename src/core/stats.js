// Statistics used by the pack overview UI and the import report.
import { evidenceSummary } from './evidence.js';

function countMacros(text) {
    const m = String(text ?? '').match(/\{\{/g);
    return m ? m.length : 0;
}

function tagCounts(items, field) {
    const map = new Map();
    for (const item of items ?? []) {
        for (const tag of item?.[field] ?? []) {
            const key = String(tag);
            map.set(key, (map.get(key) ?? 0) + 1);
        }
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
}

export function computeStats(pack, evidenceIndex) {
    const techniques = pack.techniques ?? [];
    const samples = pack.samples ?? [];
    const links = pack.links ?? [];
    const techById = new Map(techniques.map((t) => [t.id, t]));
    const sampleById = new Map(samples.map((s) => [s.id, s]));

    const techLinks = new Map();
    const sampleLinks = new Map();
    const byRelevance = { high: 0, medium: 0, low: 0 };
    for (const link of links) {
        byRelevance[link.relevance] = (byRelevance[link.relevance] ?? 0) + 1;
        if (!techLinks.has(link.technique_id)) techLinks.set(link.technique_id, []);
        if (!sampleLinks.has(link.sample_id)) sampleLinks.set(link.sample_id, []);
        techLinks.get(link.technique_id).push(link.sample_id);
        sampleLinks.get(link.sample_id).push(link.technique_id);
    }

    const chapters = new Map();
    for (const s of samples) {
        const chapter = String(s.source?.chapter ?? '(未标注)');
        const entry = chapters.get(chapter) ?? { chapter, samples: 0, chars: 0 };
        entry.samples += 1;
        entry.chars += String(s.text ?? '').length;
        chapters.set(chapter, entry);
    }

    const textGroups = new Map();
    for (const s of samples) {
        const key = String(s.text ?? '');
        if (!key) continue;
        textGroups.set(key, [...(textGroups.get(key) ?? []), s.id]);
    }
    const duplicateTexts = [...textGroups.values()].filter((ids) => ids.length > 1).map((ids) => ({ ids }));

    const macro = {
        core: countMacros(pack.core?.text),
        techniques: techniques.reduce((n, t) => n + countMacros(t.instruction) + countMacros((t.avoid ?? []).join('')), 0),
        samples: samples.reduce((n, s) => n + countMacros(s.text), 0),
    };

    return {
        counts: {
            techniques: techniques.length,
            samples: samples.length,
            links: links.length,
            evidence: evidenceIndex?.list?.length ?? 0,
            evidenceUsable: evidenceIndex?.list?.filter((e) => e.usable).length ?? 0,
        },
        chars: {
            core: String(pack.core?.text ?? '').length,
            samples: samples.reduce((n, s) => n + String(s.text ?? '').length, 0),
            instruction: techniques.reduce((n, t) => n + String(t.instruction ?? '').length, 0),
            total: String(pack.core?.text ?? '').length + samples.reduce((n, s) => n + String(s.text ?? '').length, 0),
        },
        tags: {
            technique: {
                scene: tagCounts(techniques, 'scene_tags'),
                emotion: tagCounts(techniques, 'emotion_tags'),
                technique: tagCounts(techniques, 'technique_tags'),
            },
            sample: {
                scene: tagCounts(samples, 'scene_tags'),
                emotion: tagCounts(samples, 'emotion_tags'),
                technique: tagCounts(samples, 'technique_tags'),
            },
        },
        chapters: [...chapters.values()].sort((a, b) => b.samples - a.samples),
        isolated: {
            samples: samples.filter((s) => !sampleLinks.has(s.id)).map((s) => s.id),
            techniques: techniques.filter((t) => !techLinks.has(t.id)).map((t) => t.id),
        },
        duplicateTexts,
        macroOccurrences: macro,
        links: { byRelevance, coveredSamples: sampleLinks.size, coveredTechniques: techLinks.size, dangling: links.filter((l) => !techById.has(l.technique_id) || !sampleById.has(l.sample_id)).length },
        evidence: evidenceSummary(evidenceIndex),
    };
}
