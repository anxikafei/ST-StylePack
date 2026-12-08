// Normalized internal pack model + derivations (id maps, link maps, tag index, evidence, stats).
import { SCHEMA_VERSION } from './constants.js';
import { contentHash, sha256Hex } from './hashes.js';
import { buildEvidenceIndex } from './evidence.js';
import { computeStats } from './stats.js';

function uuid() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function normalizeTechnique(t) {
    return {
        ...t,
        id: String(t.id ?? ''),
        category: String(t.category ?? ''),
        name: String(t.name ?? ''),
        description: String(t.description ?? ''),
        instruction: String(t.instruction ?? ''),
        trigger: String(t.trigger ?? ''),
        avoid_when: String(t.avoid_when ?? ''),
        avoid: asArray(t.avoid).map(String),
        scene_tags: asArray(t.scene_tags).map(String),
        emotion_tags: asArray(t.emotion_tags).map(String),
        technique_tags: asArray(t.technique_tags).map(String),
        confidence: t.confidence ?? 'medium',
        evidence: asArray(t.evidence).map((e) => ({ chapter: String(e?.chapter ?? ''), locator: String(e?.locator ?? ''), ...(e?._stylepack ? { _stylepack: e._stylepack } : {}) })),
        sample_ids: asArray(t.sample_ids).map(String),
    };
}

function normalizeSample(s) {
    return {
        ...s,
        id: String(s.id ?? ''),
        text: String(s.text ?? ''),
        source: { chapter: String(s.source?.chapter ?? ''), locator: String(s.source?.locator ?? '') },
        retrieval_text: String(s.retrieval_text ?? ''),
        scene_tags: asArray(s.scene_tags).map(String),
        emotion_tags: asArray(s.emotion_tags).map(String),
        technique_tags: asArray(s.technique_tags).map(String),
        style_features: asArray(s.style_features).map(String),
        perspective: String(s.perspective ?? ''),
        pacing: String(s.pacing ?? ''),
        quality: s.quality ?? 'medium',
        technique_ids: asArray(s.technique_ids).map(String),
    };
}

function normalizeLink(l) {
    return {
        technique_id: String(l.technique_id ?? ''),
        sample_id: String(l.sample_id ?? ''),
        relevance: l.relevance ?? 'medium',
        reason: String(l.reason ?? ''),
    };
}

function buildTagIndex(techniques, samples) {
    const make = () => ({ scene: new Map(), emotion: new Map(), technique: new Map() });
    const add = (bucket, tags, id) => {
        for (const tag of tags ?? []) {
            const key = String(tag);
            if (!bucket.has(key)) bucket.set(key, []);
            bucket.get(key).push(id);
        }
    };
    const technique = make();
    const sample = make();
    for (const t of techniques) {
        add(technique.scene, t.scene_tags, t.id);
        add(technique.emotion, t.emotion_tags, t.id);
        add(technique.technique, t.technique_tags, t.id);
    }
    for (const s of samples) {
        add(sample.scene, s.scene_tags, s.id);
        add(sample.emotion, s.emotion_tags, s.id);
        add(sample.technique, s.technique_tags, s.id);
    }
    return { technique, sample };
}

/**
 * Build the normalized pack from already-parsed loose assets.
 * @param {object} input
 * @param {object} input.manifestRaw raw manifest object
 * @param {string} input.styleText
 * @param {any[]} input.techniques
 * @param {any[]} input.samples
 * @param {any[]} input.links
 * @param {Record<string,{name:string,bytes:number,sha256:string}>} [input.sourceFiles]
 */
export async function buildPack({ manifestRaw, styleText, techniques, samples, links, sourceFiles = {} }) {
    const now = new Date().toISOString();
    const manifest = {
        ...manifestRaw,
        schema_version: String(manifestRaw?.schema_version ?? SCHEMA_VERSION),
        id: String(manifestRaw?.id ?? uuid()),
        name: String(manifestRaw?.name ?? '(未命名文风包)'),
        version: String(manifestRaw?.version ?? '0.0.0'),
        description: String(manifestRaw?.description ?? ''),
        language: String(manifestRaw?.language ?? 'zh-CN'),
        tags: asArray(manifestRaw?.tags).map(String),
        recommended_for: asArray(manifestRaw?.recommended_for).map(String),
        limitations: asArray(manifestRaw?.limitations).map(String),
        assets: manifestRaw?.assets ?? {},
        source: manifestRaw?.source ?? {},
        _stylepack: {
            imported_at: now,
            original_schema_version: String(manifestRaw?.schema_version ?? ''),
            original_id_present: Boolean(manifestRaw?.id),
            source_files: sourceFiles,
        },
    };

    const normalizedTechniques = asArray(techniques).map(normalizeTechnique);
    const normalizedSamples = asArray(samples).map(normalizeSample);
    const normalizedLinks = asArray(links).map(normalizeLink);

    const evidenceIndex = buildEvidenceIndex(normalizedTechniques, normalizedSamples);

    const idMap = { techniques: new Map(), samples: new Map() };
    for (const t of normalizedTechniques) idMap.techniques.set(t.id, t);
    for (const s of normalizedSamples) idMap.samples.set(s.id, s);

    const linkMap = { techniqueToSamples: new Map(), sampleToTechniques: new Map() };
    for (const link of normalizedLinks) {
        if (!linkMap.techniqueToSamples.has(link.technique_id)) linkMap.techniqueToSamples.set(link.technique_id, []);
        if (!linkMap.sampleToTechniques.has(link.sample_id)) linkMap.sampleToTechniques.set(link.sample_id, []);
        linkMap.techniqueToSamples.get(link.technique_id).push({ sampleId: link.sample_id, relevance: link.relevance, reason: link.reason });
        linkMap.sampleToTechniques.get(link.sample_id).push({ techniqueId: link.technique_id, relevance: link.relevance, reason: link.reason });
    }

    const coreText = String(styleText ?? '');
    const redacted = hasOmittedAssets(normalizedTechniques, normalizedSamples);
    const pack = {
        schemaVersion: manifest.schema_version,
        manifest,
        core: { text: coreText, sha256: await sha256Hex(coreText) },
        techniques: normalizedTechniques,
        samples: normalizedSamples,
        links: normalizedLinks,
        readOnly: manifest.language !== 'zh-CN' || redacted,
        redacted,
        derived: {
            idMap,
            linkMap,
            tagIndex: buildTagIndex(normalizedTechniques, normalizedSamples),
            evidenceIndex,
        },
    };
    pack.derived.stats = computeStats(pack, evidenceIndex);
    pack.contentHash = await contentHash({
        id: manifest.id,
        version: manifest.version,
        core: pack.core.sha256,
        techniques: normalizedTechniques,
        samples: normalizedSamples,
        links: normalizedLinks,
    });
    return pack;
}

/** Rebuild a pack from a parsed bundle (no re-normalization surprises). */
export async function packFromBundle(bundle) {
    const t = bundle.techniques.map(normalizeTechnique);
    const s = bundle.samples.map(normalizeSample);
    const l = bundle.links.map(normalizeLink);
    const evidenceIndex = buildEvidenceIndex(t, s);
    const idMap = { techniques: new Map(t.map((x) => [x.id, x])), samples: new Map(s.map((x) => [x.id, x])) };
    const linkMap = { techniqueToSamples: new Map(), sampleToTechniques: new Map() };
    for (const link of l) {
        if (!linkMap.techniqueToSamples.has(link.technique_id)) linkMap.techniqueToSamples.set(link.technique_id, []);
        if (!linkMap.sampleToTechniques.has(link.sample_id)) linkMap.sampleToTechniques.set(link.sample_id, []);
        linkMap.techniqueToSamples.get(link.technique_id).push({ sampleId: link.sample_id, relevance: link.relevance, reason: link.reason });
        linkMap.sampleToTechniques.get(link.sample_id).push({ techniqueId: link.technique_id, relevance: link.relevance, reason: link.reason });
    }
    const coreText = String(bundle.core?.text ?? '');
    const redacted = bundle.integrity?.redacted === true || Boolean(bundle.integrity?.redactedFields?.length)
        || bundle.pack?._stylepack?.redacted === true || hasOmittedAssets(t, s);
    const pack = {
        schemaVersion: String(bundle.pack?.schema_version ?? SCHEMA_VERSION),
        manifest: bundle.pack,
        core: { text: coreText, sha256: await sha256Hex(coreText) },
        techniques: t,
        samples: s,
        links: l,
        readOnly: String(bundle.pack?.language) !== 'zh-CN' || redacted,
        redacted,
        derived: { idMap, linkMap, tagIndex: buildTagIndex(t, s), evidenceIndex },
    };
    pack.derived.stats = computeStats(pack, evidenceIndex);
    pack.contentHash = await contentHash({ id: pack.manifest.id, version: pack.manifest.version, core: pack.core.sha256, techniques: t, samples: s, links: l });
    return pack;
}

function hasOmittedAssets(techniques, samples) {
    return samples.some((s) => s._stylepack?.textOmitted === true)
        || techniques.some((t) => t._stylepack?.evidenceOmitted === true);
}

export function indexEntry(pack, fileName, contentHashValue) {
    return {
        id: pack.manifest.id,
        name: pack.manifest.name,
        version: pack.manifest.version,
        schemaVersion: pack.schemaVersion,
        language: pack.manifest.language,
        file: fileName,
        contentHash: contentHashValue ?? pack.contentHash,
        counts: pack.derived.stats.counts,
        chars: { core: pack.derived.stats.chars.core, samples: pack.derived.stats.chars.samples },
        readOnly: !!pack.readOnly,
        redacted: !!pack.redacted,
        importedAt: pack.manifest._stylepack?.imported_at ?? new Date().toISOString(),
        enabled: true,
    };
}

