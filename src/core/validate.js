// Structural + referential validation (STYLEPACK_SPEC.md §6).
import { ENUMS, LIMITS } from './constants.js';

const HTML_TAG = /<\s*[a-z][^>]*>/i;

function mk(level, code, message, extra = {}) {
    return { level, code, message, ...extra };
}

function checkText(field, value, { file, itemId, max, required = false, requiredMessage = '为必填项' }, errors, warnings) {
    if (value === undefined || value === null || String(value).trim() === '') {
        if (required) errors.push(mk('E', 'SP-E104', `${field} ${requiredMessage}`, { file, itemId }));
        else warnings.push(mk('W', 'SP-W107', `${field} 为空`, { file, itemId }));
        return;
    }
    if (max && String(value).length > max) {
        errors.push(mk('E', 'SP-E104', `${field} 超长（${String(value).length} > ${max}）`, { file, itemId }));
    }
}

/**
 * @param {object} pack normalized pack (see model.buildPack)
 * @param {{autoFixMirrors?: boolean}} [options]
 */
export function validatePack(pack, { autoFixMirrors = false } = {}) {
    const errors = [];
    const warnings = [];
    const techFile = 'techniques.json';
    const sampleFile = 'samples.jsonl';
    const linkFile = 'link.json';

    // ---- pack / manifest ----
    const m = pack.manifest;
    checkText('name', m.name, { file: 'manifest.json', max: LIMITS.name, required: true, requiredMessage: '不能为空' }, errors, warnings);
    checkText('version', m.version, { file: 'manifest.json', max: 40, required: true, requiredMessage: '不能为空' }, errors, warnings);
    if (!m._stylepack?.original_id_present) {
        warnings.push(mk('W', 'SP-W105', 'manifest 缺 id，已生成新 id（建议回填）', { file: 'manifest.json' }));
    }
    if (String(m.language) !== 'zh-CN') {
        warnings.push(mk('W', 'SP-W116', `language=${m.language}，当前仅支持中文包，将以只读模式导入`, { file: 'manifest.json' }));
    }
    if (String(m.schema_version).split('.')[0] !== '1') {
        errors.push(mk('E', 'SP-E101', `schema_version 主版本不支持：${m.schema_version}`, { file: 'manifest.json' }));
    }
    checkText('core.text', pack.core.text, { file: 'style.md', max: LIMITS.coreText, required: true, requiredMessage: '不能为空' }, errors, warnings);

    // ---- techniques ----
    const techIds = new Set();
    for (const t of pack.techniques) {
        const itemId = t.id || '(缺 id)';
        if (!t.id) errors.push(mk('E', 'SP-E104', 'technique.id 为必填项', { file: techFile, itemId }));
        else if (techIds.has(t.id)) errors.push(mk('E', 'SP-E105', `technique.id 重复：${t.id}`, { file: techFile, itemId }));
        else techIds.add(t.id);
        checkText('name', t.name, { file: techFile, itemId, max: LIMITS.name_, required: true }, errors, warnings);
        checkText('instruction', t.instruction, { file: techFile, itemId, max: LIMITS.instruction, required: true }, errors, warnings);
        checkText('description', t.description, { file: techFile, itemId, max: LIMITS.description }, errors, warnings);
        checkText('trigger', t.trigger, { file: techFile, itemId, max: LIMITS.trigger }, errors, warnings);
        checkText('avoid_when', t.avoid_when, { file: techFile, itemId, max: LIMITS.avoidWhen }, errors, warnings);
        if (!ENUMS.confidence.includes(t.confidence)) errors.push(mk('E', 'SP-E106', `confidence 非法：${t.confidence}`, { file: techFile, itemId }));
        for (const tag of [t.category, ...t.scene_tags, ...t.emotion_tags, ...t.technique_tags]) {
            if (String(tag).length > LIMITS.tag) errors.push(mk('E', 'SP-E104', `标签超长（>${LIMITS.tag}）：${tag}`, { file: techFile, itemId }));
        }
        if (!Array.isArray(t.sample_ids)) errors.push(mk('E', 'SP-E104', 'sample_ids 必须是数组', { file: techFile, itemId }));
    }

    // ---- samples ----
    const sampleIds = new Set();
    const textSeen = new Map();
    for (const s of pack.samples) {
        const itemId = s.id || '(缺 id)';
        if (!s.id) errors.push(mk('E', 'SP-E104', 'sample.id 为必填项', { file: sampleFile, itemId }));
        else if (sampleIds.has(s.id)) errors.push(mk('E', 'SP-E105', `sample.id 重复：${s.id}`, { file: sampleFile, itemId }));
        else sampleIds.add(s.id);
        if (s._stylepack?.textOmitted === true) {
            if (warnings.filter((w) => w.code === 'SP-W118').length === 0) warnings.push(mk('W', 'SP-W118', '分享包已剔除原文正文与证据引句，导入后为只读', { file: sampleFile }));
        } else {
            checkText('text', s.text, { file: sampleFile, itemId, max: LIMITS.sampleText, required: true }, errors, warnings);
        }
        checkText('retrieval_text', s.retrieval_text, { file: sampleFile, itemId, max: LIMITS.description }, errors, warnings);
        if (!ENUMS.quality.includes(s.quality)) errors.push(mk('E', 'SP-E106', `quality 非法：${s.quality}`, { file: sampleFile, itemId }));
        for (const tag of [...s.scene_tags, ...s.emotion_tags, ...s.technique_tags]) {
            if (String(tag).length > LIMITS.tag) errors.push(mk('E', 'SP-E104', `标签超长（>${LIMITS.tag}）：${tag}`, { file: sampleFile, itemId }));
        }
        if (!Array.isArray(s.technique_ids)) errors.push(mk('E', 'SP-E104', 'technique_ids 必须是数组', { file: sampleFile, itemId }));
        if (HTML_TAG.test(s.text)) warnings.push(mk('W', 'SP-W115', '正文含 HTML 标签（按原文保留，仅提示）', { file: sampleFile, itemId }));
        const key = s.text;
        if (key) textSeen.set(key, [...(textSeen.get(key) ?? []), s.id]);
    }
    for (const ids of textSeen.values()) {
        if (ids.length > 1) warnings.push(mk('W', 'SP-W114', `多条的正文完全相同：${ids.join(', ')}`, { file: sampleFile, itemId: ids[0] }));
    }

    // ---- links ----
    const pairs = new Set();
    for (const link of pack.links) {
        const itemId = `${link.technique_id}->${link.sample_id}`;
        if (!link.technique_id || !link.sample_id) errors.push(mk('E', 'SP-E104', 'link 缺 technique_id/sample_id', { file: linkFile, itemId }));
        if (!ENUMS.relevance.includes(link.relevance)) errors.push(mk('E', 'SP-E106', `relevance 非法：${link.relevance}`, { file: linkFile, itemId }));
        if (link.reason.length > LIMITS.reason) errors.push(mk('E', 'SP-E104', 'reason 超长', { file: linkFile, itemId }));
        const key = `${link.technique_id}::${link.sample_id}`;
        if (pairs.has(key)) errors.push(mk('E', 'SP-E105', '同一 (technique_id, sample_id) 重复', { file: linkFile, itemId }));
        pairs.add(key);
    }

    // ---- C-01 dangling refs ----
    const dangling = pack.links.filter((l) => !techIds.has(l.technique_id) || !sampleIds.has(l.sample_id));
    for (const l of dangling) {
        errors.push(mk('E', 'SP-E107', `关联引用了不存在的 id：${l.technique_id} -> ${l.sample_id}`, { file: linkFile, itemId: `${l.technique_id}->${l.sample_id}` }));
    }

    if (autoFixMirrors) {
        let fixed = 0;
        for (const t of pack.techniques) {
            const fromLinks = pack.links.filter((l) => l.technique_id === t.id).map((l) => l.sample_id);
            if (JSON.stringify([...t.sample_ids].sort()) !== JSON.stringify([...fromLinks].sort())) {
                t.sample_ids = fromLinks;
                fixed += 1;
            }
        }
        for (const s of pack.samples) {
            const fromLinks = pack.links.filter((l) => l.sample_id === s.id).map((l) => l.technique_id);
            if (JSON.stringify([...s.technique_ids].sort()) !== JSON.stringify([...fromLinks].sort())) {
                s.technique_ids = fromLinks;
                fixed += 1;
            }
        }
        if (fixed > 0) {
            warnings.push(mk('W', 'SP-W117', `已按 link.json 修正 ${fixed} 处镜像字段（仅作用于导入副本，原文件未改动）`, { file: 'link.json' }));
        }
    }

    // ---- C-03/C-04 mirror equality ----
    for (const t of pack.techniques) {
        const fromLinks = new Set(pack.links.filter((l) => l.technique_id === t.id).map((l) => l.sample_id));
        const fromMirror = new Set(t.sample_ids);
        const onlyMirror = [...fromMirror].filter((id) => !fromLinks.has(id));
        const onlyLinks = [...fromLinks].filter((id) => !fromMirror.has(id));
        if (onlyMirror.length || onlyLinks.length) {
            errors.push(mk('E', 'SP-E107', `technique ${t.id} 的 sample_ids 与 link.json 不一致（镜像多：${onlyMirror.join(',') || '无'}；link 多：${onlyLinks.join(',') || '无'}）`, { file: techFile, itemId: t.id }));
        }
    }
    for (const s of pack.samples) {
        const fromLinks = new Set(pack.links.filter((l) => l.sample_id === s.id).map((l) => l.technique_id));
        const fromMirror = new Set(s.technique_ids);
        const onlyMirror = [...fromMirror].filter((id) => !fromLinks.has(id));
        const onlyLinks = [...fromLinks].filter((id) => !fromMirror.has(id));
        if (onlyMirror.length || onlyLinks.length) {
            errors.push(mk('E', 'SP-E107', `sample ${s.id} 的 technique_ids 与 link.json 不一致（镜像多：${onlyMirror.join(',') || '无'}；link 多：${onlyLinks.join(',') || '无'}）`, { file: sampleFile, itemId: s.id }));
        }
    }

    // ---- warnings from stats ----
    const stats = pack.derived?.stats;
    if (stats) {
        const totalMacros = stats.macroOccurrences.core + stats.macroOccurrences.techniques + stats.macroOccurrences.samples;
        if (totalMacros > 0) {
            warnings.push(mk('W', 'SP-W110', `资产文本含 {{ }} 共 ${totalMacros} 处，注入时会按 ZWSP 方案转义（不修改原资产）`, { file: 'manifest.json' }));
        }
        for (const id of stats.isolated.samples) {
            warnings.push(mk('W', 'SP-W112', `样本 ${id} 未被任何技法关联`, { file: sampleFile, itemId: id }));
        }
        for (const id of stats.isolated.techniques) {
            warnings.push(mk('W', 'SP-W112', `技法 ${id} 未关联任何样本`, { file: techFile, itemId: id }));
        }
    }

    return { errors, warnings };
}

export function hasBlockingErrors(issues) {
    return (issues?.errors?.length ?? 0) > 0;
}


