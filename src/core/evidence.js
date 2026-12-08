// Evidence provenance with three match tiers (exact / whitespace-normalized / unmatched).
import { EVIDENCE_MIN_CHARS } from './constants.js';

function locate(sampleText, locator) {
    if (!locator) return null;
    const exact = sampleText.indexOf(locator);
    if (exact >= 0) return { type: 'exact', start: exact, end: exact + locator.length };
    const nLoc = locator.replace(/\s+/g, '');
    if (!nLoc) return null;
    const nText = sampleText.replace(/\s+/g, '');
    const nIdx = nText.indexOf(nLoc);
    if (nIdx < 0) return null;
    // Map normalized index back to original character range.
    let count = -1;
    let start = -1;
    let end = -1;
    for (let i = 0; i < sampleText.length; i++) {
        if (/\s/.test(sampleText[i])) continue;
        count += 1;
        if (count === nIdx && start < 0) start = i;
        if (count === nIdx + nLoc.length - 1) { end = i + 1; break; }
    }
    if (start < 0 || end < 0) return null;
    return { type: 'normalized', start, end };
}

/**
 * @returns {{list: object[], byId: Map<string, object>}}
 * entry: evidenceId, techniqueId, chapter, locator, provenance, matchType,
 *        sampleId, rangeStart, rangeEnd, verifiedSampleIds[], usable
 */
export function buildEvidenceIndex(techniques, samples) {
    const sampleTexts = (samples ?? []).map((s) => ({ id: s.id, text: String(s.text ?? '') }));
    const list = [];
    const byId = new Map();

    for (const tech of techniques ?? []) {
        const items = Array.isArray(tech.evidence) ? tech.evidence : [];
        items.forEach((ev, i) => {
            const chapter = String(ev?.chapter ?? '').trim();
            const locator = String(ev?.locator ?? '').trim();
            const syntheticFlag = ev?._stylepack?.synthetic === true;
            let found = null;
            let matchedSample = null;
            if (!syntheticFlag && locator) {
                for (const s of sampleTexts) {
                    const hit = locate(s.text, locator);
                    if (hit) { found = hit; matchedSample = s; break; }
                }
            }
            let provenance;
            if (syntheticFlag || !locator) provenance = 'synthetic';
            else if (found) provenance = 'verified_quote';
            else provenance = 'unverified_quote';

            const entry = {
                evidenceId: `${tech.id}#${i}`,
                techniqueId: tech.id,
                chapter,
                locator,
                provenance,
                matchType: found?.type ?? 'none',
                sampleId: matchedSample?.id ?? null,
                rangeStart: found?.start ?? null,
                rangeEnd: found?.end ?? null,
                verifiedSampleIds: matchedSample ? [matchedSample.id] : [],
                usable: provenance === 'verified_quote' && locator.length >= EVIDENCE_MIN_CHARS,
            };
            list.push(entry);
            byId.set(entry.evidenceId, entry);
        });
    }
    return { list, byId };
}

export function evidenceSummary(evidenceIndex) {
    const list = evidenceIndex?.list ?? [];
    const summary = {
        total: list.length,
        verified_quote: 0, unverified_quote: 0, synthetic: 0, usable: 0,
        exact: 0, normalized: 0, none: 0,
    };
    for (const e of list) {
        summary[e.provenance] += 1;
        if (e.usable) summary.usable += 1;
        if (e.matchType === 'exact') summary.exact += 1;
        else if (e.matchType === 'normalized') summary.normalized += 1;
        else summary.none += 1;
    }
    return summary;
}
