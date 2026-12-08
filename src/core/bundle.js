// Serialization: bundle, archives, digests, redaction.
import { BUNDLE_FORMAT, BUNDLE_VERSION, SCHEMA_VERSION } from './constants.js';
import { sha256Hex, stableStringify } from './hashes.js';

export function serializeSamples(samples) {
    return samples.map((s) => JSON.stringify(s)).join('\n') + '\n';
}

export function sanitizeFileName(name) {
    return String(name).replace(/[^a-zA-Z0-9_.-]/g, '_');
}

export function suggestBundleName(pack) {
    return `stylepack_${sanitizeFileName(`${pack.manifest.name}-${pack.manifest.version}`)}.json`;
}

export function suggestPackFileName(pack) {
    return sanitizeFileName(`stylepack_${pack.manifest.id}_v${pack.manifest.version}.json`);
}

/** Content-only digest: stable across copy (id/version changes) and independent of source files. */
export async function computePayloadHash({ coreSha, techniques, samples, links }) {
    return sha256Hex(stableStringify({
        core: coreSha,
        techniques: techniques.map(({ _stylepack, ...rest }) => rest),
        samples: samples.map(({ _stylepack, ...rest }) => rest),
        links,
    }));
}

/** Digest of the original five source files (or null when unavailable). */
export function sourceAssetsDigest(pack) {
    const files = pack.manifest?._stylepack?.source_files ?? null;
    if (!files) return null;
    const out = {};
    for (const [name, meta] of Object.entries(files)) out[name] = meta?.sha256 ?? null;
    return out;
}

/**
 * @param {object} pack
 * @param {{profile?: string, includeSampleText?: boolean, includeEvidence?: boolean}} opts
 */
const REDACTED_FIELDS = [
    'samples[].text', 'samples[].retrieval_text', 'samples[].style_features',
    'techniques[].evidence', 'techniques[].description', 'techniques[].trigger', 'techniques[].avoid_when',
    'links[].reason',
];

/** Conservative whitelist redaction: keep ids/tags/links/instruction so the pack can be re-imported. */
function redactForShare(pack) {
    const samples = pack.samples.map((s) => ({
        id: s.id,
        text: '',
        source: { chapter: s.source?.chapter ?? '' },
        scene_tags: s.scene_tags ?? [],
        emotion_tags: s.emotion_tags ?? [],
        technique_tags: s.technique_tags ?? [],
        perspective: s.perspective ?? '',
        pacing: s.pacing ?? '',
        quality: s.quality ?? 'medium',
        technique_ids: s.technique_ids ?? [],
        retrieval_text: '',
        style_features: [],
        _stylepack: { ...(s._stylepack ?? {}), textOmitted: true },
    }));
    const techniques = pack.techniques.map((t) => ({
        id: t.id,
        category: t.category ?? '',
        name: t.name ?? '',
        instruction: t.instruction ?? '',
        avoid: t.avoid ?? [],
        scene_tags: t.scene_tags ?? [],
        emotion_tags: t.emotion_tags ?? [],
        technique_tags: t.technique_tags ?? [],
        confidence: t.confidence ?? 'medium',
        sample_ids: t.sample_ids ?? [],
        description: '',
        trigger: '',
        avoid_when: '',
        evidence: [],
        _stylepack: { ...(t._stylepack ?? {}), evidenceOmitted: true },
    }));
    const links = pack.links.map((l) => ({ technique_id: l.technique_id, sample_id: l.sample_id, relevance: l.relevance, reason: '' }));
    return { samples, techniques, links };
}

export async function buildBundleObject(pack, { profile = 'share', includeSampleText = true } = {}) {
    const redacted = !includeSampleText;
    const form = redacted ? redactForShare(pack) : { samples: pack.samples, techniques: pack.techniques, links: pack.links };
    const samples = form.samples;
    const techniques = form.techniques;
    const links = form.links;

    const payloadHash = await computePayloadHash({
        coreSha: pack.core.sha256,
        techniques,
        samples,
        links: pack.links,
    });

    return {
        $format: BUNDLE_FORMAT,
        schema_version: SCHEMA_VERSION,
        bundle_version: BUNDLE_VERSION,
        exported_at: new Date().toISOString(),
        export_profile: profile,
        generator: { app: 'ST-StylePack', app_version: '0.1.0' },
        pack: pack.manifest,
        core: { text: pack.core.text, source_file: 'style.md', sha256: pack.core.sha256 },
        techniques,
        samples,
        links,
        integrity: {
            algorithm: 'sha256',
            sourceAssets: sourceAssetsDigest(pack),
            payloadHash,
            redacted,
            redactedFields: redacted ? REDACTED_FIELDS : [],
        },
    };
}

/**
 * Full archive: packs + config + active selection + missing report.
 * @param {{packs: object[], config: object, active: object|null, profile: string,
 *          missing?: object[], includeLogs?: boolean, logs?: any[]}} input
 */
export async function buildArchiveObject({ packs, config, active = null, profile, missing = [], includeLogs = false, logs = null }) {
    const bundles = [];
    for (const pack of packs) {
        const includeText = profile === 'share' ? (config?.io?.shareIncludeSampleText ?? true) : true;
        bundles.push(await buildBundleObject(pack, { profile, includeSampleText: includeText }));
    }
    const archive = {
        $format: 'st-stylepack-backup',
        schema_version: SCHEMA_VERSION,
        bundle_version: BUNDLE_VERSION,
        exported_at: new Date().toISOString(),
        export_profile: profile,
        generator: { app: 'ST-StylePack', app_version: '0.1.0' },
        complete: missing.length === 0,
        missing,
        selection: { active },
        packs: bundles,
    };
    if (profile !== 'share') archive.config = config;
    if (profile === 'full-backup' && includeLogs) archive.logs = logs;
    return archive;
}

export function parseArchive(text, name = 'archive') {
    let obj;
    try {
        obj = JSON.parse(String(text));
    } catch (e) {
        throw Object.assign(new Error(`${name} 不是合法 JSON：${e.message}`), { code: 'SP-E103' });
    }
    if (obj?.$format !== 'st-stylepack-backup') {
        throw Object.assign(new Error('不是 ST-StylePack 归档文件'), { code: 'SP-E101' });
    }
    return obj;
}

export function toJson(value) {
    return JSON.stringify(value, null, 2);
}

export function suggestArchiveName(profile) {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    return `stylepack-${profile}-${stamp}.json`;
}

