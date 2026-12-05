/**
 * Illuminate\Session\Store: attributes with Laravel's flash bookkeeping
 * (`_flash.old` / `_flash.new`), the CSRF `_token` and `_previous.url`.
 * Persistence (cookie + `sessions` table, or array in tests) is a SessionHandler.
 */
import crypto from 'node:crypto';
import { nowMs } from '@/server/laravel/clockState';

export interface SessionMeta {
    userId: number | null;
    ipAddress: string | null;
    userAgent: string | null;
}

/**
 * Persistence for a session. `read` returns the stored payload (base64 JSON, the
 * `sessions.payload` column as is) or '' when missing or expired.
 */
export interface SessionHandler {
    read(id: string): Promise<string>;
    write(id: string, payload: string, meta: SessionMeta): Promise<void>;
    destroy(id: string): Promise<void>;
    /** Delete sessions idle for more than `lifetimeSeconds` (the GC lottery). */
    gc?(lifetimeSeconds: number): Promise<number>;
}

/** Keeps sessions in memory (SESSION_DRIVER=array; tests). Expiry follows `lifetimeMinutes`. */
export class ArraySessionHandler implements SessionHandler {
    readonly sessions = new Map<string, string>();
    readonly meta = new Map<string, SessionMeta & { lastActivity: number }>();

    constructor(
        protected lifetimeMinutes = 120,
        protected clock: () => number = () => Math.floor(nowMs() / 1000),
    ) {}

    async read(id: string) {
        const meta = this.meta.get(id);
        if (meta && meta.lastActivity < this.clock() - this.lifetimeMinutes * 60) return '';
        return this.sessions.get(id) ?? '';
    }
    async write(id: string, payload: string, meta: SessionMeta = { userId: null, ipAddress: null, userAgent: null }) {
        this.sessions.set(id, payload);
        this.meta.set(id, { ...meta, lastActivity: this.clock() });
    }
    async destroy(id: string) {
        this.sessions.delete(id);
        this.meta.delete(id);
    }
    async gc(lifetimeSeconds: number) {
        let n = 0;
        for (const [id, meta] of this.meta) {
            if (meta.lastActivity <= this.clock() - lifetimeSeconds) {
                await this.destroy(id);
                n++;
            }
        }
        return n;
    }
}

type Bag = Record<string, unknown>;

function dataGet(target: unknown, key: string): unknown {
    if (target && typeof target === 'object' && Object.hasOwn(target, key)) return (target as Bag)[key];
    let cur: unknown = target;
    for (const part of key.split('.')) {
        if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return undefined;
        cur = (cur as Bag)[part];
    }
    return cur;
}

function dataSet(target: Bag, key: string, value: unknown): void {
    const parts = key.split('.');
    // `__proto__` would reach Object.prototype; other names are only walked when they are own properties.
    if (parts.includes('__proto__')) return;
    let cur = target;
    for (const part of parts.slice(0, -1)) {
        if (!Object.hasOwn(cur, part) || cur[part] === null || typeof cur[part] !== 'object') cur[part] = {};
        cur = cur[part] as Bag;
    }
    cur[parts[parts.length - 1]] = value;
}

function dataForget(target: Bag, key: string): void {
    if (Object.hasOwn(target, key)) {
        delete target[key];
        return;
    }
    const parts = key.split('.');
    let cur: unknown = target;
    for (const part of parts.slice(0, -1)) {
        if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return;
        cur = (cur as Bag)[part];
    }
    if (cur && typeof cur === 'object') delete (cur as Bag)[parts[parts.length - 1]];
}

export class Session {
    protected attributes: Bag = {};
    protected started = false;

    constructor(
        public id: string,
        readonly name: string,
        protected readonly handler: SessionHandler,
    ) {
        if (!Session.isValidId(id)) this.id = Session.generateId();
    }

    static generateId(): string {
        // Str::random(40): alphanumeric.
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        const bytes = crypto.randomBytes(40);
        let out = '';
        for (const b of bytes) out += chars[b % chars.length];
        return out;
    }

    static isValidId(id: string | null | undefined): boolean {
        return typeof id === 'string' && /^[a-zA-Z0-9]{40}$/.test(id);
    }

    getId(): string {
        return this.id;
    }

    /**
     * Load from the handler (base64 JSON payload, Laravel's 'json' serialization).
     * Like Store::loadSession, stored values are merged over what is already set
     * (array_replace), so a long-lived Store (tests) keeps its attributes.
     */
    async start(): Promise<void> {
        const payload = await this.handler.read(this.id);
        if (payload) {
            try {
                const decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
                if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) this.attributes = { ...this.attributes, ...(decoded as Bag) };
            } catch {
                // An unreadable payload is an empty session.
            }
        }
        if (!this.has('_token')) this.regenerateToken();
        this.started = true;
    }

    isStarted(): boolean {
        return this.started;
    }

    /** Age flash data and persist. */
    async save(meta: SessionMeta = { userId: null, ipAddress: null, userAgent: null }): Promise<void> {
        this.ageFlashData();
        await this.handler.write(this.id, Buffer.from(JSON.stringify(this.attributes), 'utf8').toString('base64'), meta);
        this.started = false;
    }

    /** The payload as stored (for tests that read `sessions.payload`). */
    serialize(): string {
        return Buffer.from(JSON.stringify(this.attributes), 'utf8').toString('base64');
    }

    all(): Bag {
        return { ...this.attributes };
    }

    has(key: string | string[]): boolean {
        return (Array.isArray(key) ? key : [key]).every((k) => dataGet(this.attributes, k) !== undefined && dataGet(this.attributes, k) !== null);
    }

    exists(key: string): boolean {
        return dataGet(this.attributes, key) !== undefined;
    }

    get<T = unknown>(key: string, fallback?: T): T {
        const v = dataGet(this.attributes, key);
        return (v === undefined ? fallback : v) as T;
    }

    pull<T = unknown>(key: string, fallback?: T): T {
        const v = this.get<T>(key, fallback);
        this.forget(key);
        return v;
    }

    put(key: string | Bag, value?: unknown): void {
        if (typeof key === 'object') {
            for (const [k, v] of Object.entries(key)) dataSet(this.attributes, k, v);
            return;
        }
        dataSet(this.attributes, key, value);
    }

    push(key: string, value: unknown): void {
        const list = this.get<unknown[]>(key, []);
        this.put(key, [...list, value]);
    }

    increment(key: string, amount = 1): number {
        const v = Number(this.get(key, 0)) + amount;
        this.put(key, v);
        return v;
    }

    forget(keys: string | string[]): void {
        for (const k of Array.isArray(keys) ? keys : [keys]) dataForget(this.attributes, k);
    }

    flush(): void {
        this.attributes = {};
    }

    /** Available on the next request only. */
    flash(key: string, value: unknown = true): void {
        this.put(key, value);
        this.push('_flash.new', key);
        this.removeFromOldFlashData([key]);
    }

    /** Available for the current request only. */
    now(key: string, value: unknown): void {
        this.put(key, value);
        this.push('_flash.old', key);
    }

    reflash(): void {
        this.mergeNewFlashes(this.get<string[]>('_flash.old', []));
        this.put('_flash.old', []);
    }

    keep(keys: string | string[]): void {
        const list = Array.isArray(keys) ? keys : [keys];
        this.mergeNewFlashes(list);
        this.removeFromOldFlashData(list);
    }

    flashInput(input: Bag): void {
        this.flash('_old_input', input);
    }

    getOldInput<T = unknown>(key?: string, fallback?: T): T {
        const old = this.get<Bag>('_old_input', {});
        return (key === undefined ? old : (dataGet(old, key) ?? fallback)) as T;
    }

    hasOldInput(key?: string): boolean {
        const old = this.getOldInput(key);
        return key === undefined ? Object.keys(old as Bag).length > 0 : old !== undefined && old !== null;
    }

    ageFlashData(): void {
        this.forget(this.get<string[]>('_flash.old', []));
        this.put('_flash.old', this.get<string[]>('_flash.new', []));
        this.put('_flash.new', []);
    }

    private mergeNewFlashes(keys: string[]): void {
        const values = [...new Set([...this.get<string[]>('_flash.new', []), ...keys])];
        this.put('_flash.new', values);
    }

    private removeFromOldFlashData(keys: string[]): void {
        this.put(
            '_flash.old',
            this.get<string[]>('_flash.old', []).filter((k) => !keys.includes(k)),
        );
    }

    token(): string {
        return this.get<string>('_token');
    }

    regenerateToken(): void {
        this.put('_token', Session.generateId());
    }

    /** Store::regenerate: new id (same data) and a new CSRF token (login). */
    async regenerate(destroy = false): Promise<void> {
        await this.migrate(destroy);
        this.regenerateToken();
    }

    /** Store::migrate: new id, same data and token. */
    async migrate(destroy = false): Promise<void> {
        if (destroy) await this.handler.destroy(this.id);
        this.id = Session.generateId();
    }

    /** Store::invalidate: flush data and get a new id (logout; callers then regenerateToken()). */
    async invalidate(): Promise<void> {
        this.flush();
        await this.migrate(true);
    }

    /** Store::setId: a valid id or a fresh one. */
    setId(id: string | null | undefined): void {
        this.id = Session.isValidId(id) ? (id as string) : Session.generateId();
    }

    remove<T = unknown>(key: string): T {
        return this.pull<T>(key);
    }

    previousRoute(): string | null {
        return this.get<string | null>('_previous.route', null);
    }

    setPreviousRoute(name: string | null): void {
        this.put('_previous.route', name);
    }

    /** Store::passwordConfirmed: stamp `auth.password_confirmed_at`. */
    passwordConfirmed(): void {
        this.put('auth.password_confirmed_at', Math.floor(nowMs() / 1000));
    }

    previousUrl(): string | null {
        return this.get<string | null>('_previous.url', null);
    }

    setPreviousUrl(url: string): void {
        this.put('_previous.url', url);
    }

    getHandler(): SessionHandler {
        return this.handler;
    }
}
