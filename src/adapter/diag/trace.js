// Structured tracing: one trace per import/index/config operation (V0.1.0).
import { LOG_STORAGE_ENABLED, addEvent, putRun, putSnapshot } from '../store/log-store.js';
import { contentHash } from '../../core/hashes.js';

export const LEVELS = { ERROR: 0, WARN: 1, INFO: 2, DEBUG: 3, TRACE: 4 };

function makeId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export class Trace {
    constructor({ kind, module, logger }) {
        this.traceId = makeId(kind === 'import' ? 'imp' : kind === 'index' ? 'idx' : 'cfg');
        this.kind = kind;
        this.module = module;
        this.startedAt = Date.now();
        this.events = [];
        this.logger = logger;
        this.timers = new Map();
        this.errors = 0;
        this.warnings = 0;
    }

    mark(name) {
        this.timers.set(name, Date.now());
        return this;
    }

    since(name) {
        const t = this.timers.get(name);
        return t ? Date.now() - t : null;
    }

    event(level, code, stage, message, data = null) {
        const levelName = typeof level === 'number' ? Object.keys(LEVELS).find((k) => LEVELS[k] === level) ?? 'INFO' : String(level).toUpperCase();
        if (levelName === 'ERROR') this.errors += 1;
        if (levelName === 'WARN') this.warnings += 1;
        if (!LOG_STORAGE_ENABLED) return null;
        const cfg = this.logger?.getConfig?.() ?? null;
        if (!cfg || cfg.enabled === false) return null;
        const threshold = LEVELS[String(cfg.level ?? 'INFO').toUpperCase()] ?? LEVELS.INFO;
        if ((LEVELS[levelName] ?? LEVELS.INFO) > threshold) return null;
        let payload = data ?? null;
        if (payload && typeof payload === 'object') {
            payload = { ...payload };
            if (!cfg.recordTiming) delete payload.ms;
            if (!cfg.recordStack) delete payload.stack;
            if (cfg.redact) {
                for (const key of ['text', 'locator', 'excerpt', 'content', 'prompt', 'chat', 'reason']) delete payload[key];
            }
        }
        const ev = {
            traceId: this.traceId,
            ts: Date.now(),
            level: levelName,
            code,
            stage,
            message,
            data: payload,
        };
        this.events.push(ev);
        if (this.logger) this.logger.emit(ev, this.module);
        addEvent(ev).catch(() => { /* logging must never break the app */ });
        return ev;
    }

    error(code, stage, message, data) { return this.event('ERROR', code, stage, message, data); }
    warn(code, stage, message, data) { return this.event('WARN', code, stage, message, data); }
    info(code, stage, message, data) { return this.event('INFO', code, stage, message, data); }
    debug(code, stage, message, data) { return this.event('DEBUG', code, stage, message, data); }

    async commit(summary = {}, { config = null } = {}) {
        const cfg = this.logger?.getConfig?.() ?? null;
        const levelGate = cfg === null ? true : cfg.enabled !== false;
        const endedAt = Date.now();
        const run = {
            traceId: this.traceId,
            kind: this.kind,
            module: this.module,
            startedAt: this.startedAt,
            endedAt,
            durationMs: endedAt - this.startedAt,
            errors: this.errors,
            warnings: this.warnings,
        };
        if (!LOG_STORAGE_ENABLED) return run;
        run.summary = summary;
        run.events = this.events.map((e) => ({ ts: e.ts, level: e.level, code: e.code, stage: e.stage, message: e.message }));
        if (config) {
            const hash = await contentHash(config);
            run.configHash = hash;
            if (levelGate) putSnapshot({ hash, at: new Date().toISOString(), config }).catch(() => { });
        }
        if (levelGate) putRun(run).catch(() => { });
        return run;
    }
}

export class Logger {
    constructor(getConfig) {
        this.getConfig = getConfig;
    }

    threshold() {
        const cfg = this.getConfig?.();
        if (!cfg?.enabled) return -1;
        return LEVELS[String(cfg.level ?? 'INFO').toUpperCase()] ?? LEVELS.INFO;
    }

    emit(ev, moduleName = 'STStylePack') {
        if (!LOG_STORAGE_ENABLED) return;
        const threshold = this.threshold();
        const level = LEVELS[ev.level] ?? LEVELS.INFO;
        if (threshold < 0 || level > threshold) return;
        const line = `[STSP][${ev.code}] trace=${ev.traceId} ${ev.stage}: ${ev.message}`;
        if (ev.level === 'ERROR') console.error(line, ev.data ?? '');
        else if (ev.level === 'WARN') console.warn(line, ev.data ?? '');
        else if (ev.level === 'INFO') console.info(line);
        else console.debug(line, ev.data ?? '');
    }

    startTrace(kind, moduleName) {
        return new Trace({ kind, module: moduleName, logger: this });
    }
}



