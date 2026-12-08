// Shared constants for the ST-StylePack core. Pure data, no browser/ST APIs.

export const SCHEMA_VERSION = '1.0.0';
export const BUNDLE_FORMAT = 'st-stylepack';
export const BUNDLE_VERSION = 1;

export const DEFAULT_ASSET_NAMES = Object.freeze({
    manifest: 'manifest.json',
    core: 'style.md',
    techniques: 'techniques.json',
    samples: 'samples.jsonl',
    links: 'link.json',
});

/** Per-field hard limits. Exceeding a hard limit rejects the import (SP-E104). */
export const LIMITS = Object.freeze({
    name: 120,
    description: 2000,
    coreText: 200000,
    sampleText: 20000,
    instruction: 4000,
    trigger: 2000,
    avoidWhen: 2000,
    avoidItem: 500,
    reason: 2000,
    tag: 32,
    tags: 64,
    name_: 80,
    id: 64,
    bundleBytes: 50 * 1024 * 1024,
});

export const ENUMS = Object.freeze({
    confidence: ['high', 'medium', 'low'],
    quality: ['high', 'medium', 'low'],
    relevance: ['high', 'medium', 'low'],
    role: ['system', 'user', 'assistant'],
});

export const EVIDENCE_MIN_CHARS = 8;

export const LEVEL = Object.freeze({ ERROR: 'E', WARN: 'W', INFO: 'I', DEBUG: 'D' });

/** Error/warning codes used by V0.1.0. See LOG_SPEC.md §3. */
export const CODES = Object.freeze({
    E101: 'SP-E101',
    E102: 'SP-E102',
    E103: 'SP-E103',
    E104: 'SP-E104',
    E105: 'SP-E105',
    E106: 'SP-E106',
    E107: 'SP-E107',
    E108: 'SP-E108',
    W105: 'SP-W105',
    W110: 'SP-W110',
    W112: 'SP-W112',
    W113: 'SP-W113',
    W114: 'SP-W114',
    W115: 'SP-W115',
    W116: 'SP-W116',
    W117: 'SP-W117',
    W118: 'SP-W118',
    I101: 'SP-I101',
    D111: 'SP-D111',
});


