// Parsing of the authoring layout (5 loose files) and the single-file bundle.
import { BUNDLE_FORMAT, DEFAULT_ASSET_NAMES, LIMITS, SCHEMA_VERSION } from './constants.js';

export class PackParseError extends Error {
    constructor(code, message, extra = {}) {
        super(message);
        this.name = 'PackParseError';
        this.code = code;
        Object.assign(this, extra);
    }
}

export function basename(path) {
    return String(path ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase();
}

export function findPart(parts, fileName) {
    const wanted = basename(fileName);
    return parts.find((p) => basename(p.name) === wanted) ?? null;
}

function parseJson(text, fileName, line) {
    try {
        return JSON.parse(String(text));
    } catch {
        throw new PackParseError('SP-E103', `${fileName} 不是合法 JSON${line ? `（第 ${line} 行）` : ''}`, { file: fileName, line });
    }
}

/** Parse the four JSON/JSONL assets of the loose layout. */
export function parseLooseAssets(files) {
    const techniquesRaw = parseJson(files.techniques.text, files.techniques.name);
    const techniques = Array.isArray(techniquesRaw)
        ? techniquesRaw
        : Array.isArray(techniquesRaw?.techniques)
            ? techniquesRaw.techniques
            : (() => { throw new PackParseError('SP-E104', `${files.techniques.name} 必须是数组`, { file: files.techniques.name }); })();

    const samples = [];
    const lines = String(files.samples.text).split(/\r?\n/);
    lines.forEach((raw, index) => {
        const line = raw.trim();
        if (!line) return;
        const obj = parseJson(line, files.samples.name, index + 1);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            throw new PackParseError('SP-E104', `${files.samples.name} 第 ${index + 1} 行不是对象`, { file: files.samples.name, line: index + 1 });
        }
        samples.push(obj);
    });

    const linksRaw = parseJson(files.links.text, files.links.name);
    const links = Array.isArray(linksRaw) ? linksRaw : Array.isArray(linksRaw?.links) ? linksRaw.links : (() => {
        throw new PackParseError('SP-E104', `${files.links.name} 必须包含 links 数组`, { file: files.links.name });
    })();

    return { techniques, samples, links };
}

/** Parse the bundle JSON produced by this plugin (or a compatible generator). */
export function parseBundle(text, sourceName = 'bundle') {
    const obj = parseJson(text, sourceName);
    if (!obj || obj.$format !== BUNDLE_FORMAT) {
        throw new PackParseError('SP-E101', '不是 ST-StylePack 单文件包（$format 不符）', { file: sourceName });
    }
    const schema = String(obj.schema_version ?? '');
    if (schema.split('.')[0] !== SCHEMA_VERSION.split('.')[0]) {
        throw new PackParseError('SP-E101', `包的 schema_version 主版本不兼容：${schema || '(缺失)'}`, { file: sourceName });
    }
    if (!obj.pack || !obj.core || !Array.isArray(obj.techniques) || !Array.isArray(obj.samples) || !Array.isArray(obj.links)) {
        throw new PackParseError('SP-E104', '单文件包缺少 pack/core/techniques/samples/links', { file: sourceName });
    }
    return {
        pack: obj.pack,
        core: obj.core,
        techniques: obj.techniques,
        samples: obj.samples,
        links: obj.links,
        exportedAt: obj.exported_at ?? null,
        exportProfile: obj.export_profile ?? 'share',
        integrity: obj.integrity ?? null,
        bundleVersion: obj.bundle_version ?? 1,
    };
}

/**
 * Split arbitrary selected files into manifest + four assets.
 * @param {{name:string,text:string}[]} parts
 */
export function splitSourceParts(parts) {
    const manifestName = DEFAULT_ASSET_NAMES.manifest;
    const manifestPart = findPart(parts, manifestName);
    if (!manifestPart) {
        throw new PackParseError('SP-E102', '未找到 manifest.json（五份文件需同时导入）', { file: manifestName });
    }
    const manifest = parseJson(manifestPart.text, manifestPart.name);
    const declared = manifest?.assets ?? {};
    const names = {
        core: declared.core || DEFAULT_ASSET_NAMES.core,
        techniques: declared.techniques || DEFAULT_ASSET_NAMES.techniques,
        samples: declared.samples || DEFAULT_ASSET_NAMES.samples,
        links: declared.links || DEFAULT_ASSET_NAMES.links,
    };
    const files = {};
    const missing = [];
    for (const [key, fileName] of Object.entries(names)) {
        const part = findPart(parts, fileName) ?? findPart(parts, DEFAULT_ASSET_NAMES[key]);
        if (!part) missing.push(fileName);
        else files[key] = { name: part.name, text: part.text };
    }
    if (missing.length) {
        throw new PackParseError('SP-E102', `缺少文件：${missing.join(', ')}（manifest.assets 与实际文件名需一致）`, { file: missing.join(',') });
    }
    files.core.text = String(files.core.text);
    return { manifest, manifestPart, files };
}

export function fileLimitError(name, bytes) {
    if (bytes > LIMITS.bundleBytes) {
        return new PackParseError('SP-E108', `${name} 超过大小上限（${(LIMITS.bundleBytes / 1048576).toFixed(0)} MB）`, { file: name });
    }
    return null;
}
