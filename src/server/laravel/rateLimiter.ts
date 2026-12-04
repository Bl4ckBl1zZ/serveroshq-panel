/**
 * Illuminate\Cache\RateLimiter over the Cache (default store, or config('cache.limiter')),
 * plus Illuminate\Cache\RateLimiting\Limit / GlobalLimit / Unlimited. Async like the Cache.
 *
 *   if (await RateLimiter.tooManyAttempts(key, 5)) { const wait = await RateLimiter.availableIn(key); ... }
 *   await RateLimiter.hit(key, 60)
 *   RateLimiter.for('login', (req) => [Limit.perMinute(5).by(email + '|' + ip)])
 *   new RateLimiterService(Cache.store())      // `new RateLimiter(Cache::store())`
 *
 * Keys go through cleanRateLimiterKey() (htmlentities, then '&x...;' -> 'x') exactly as in
 * Laravel, so counters written by the PHP app keep counting. Each counter is two cache
 * entries: `<key>` (hits) and `<key>:timer` (the unix time it resets).
 *
 * Named limiters are kept outside the container, so a test's container flush doesn't drop
 * the ones registered at boot. The `throttle` middleware keys a named limit as
 * md5(limiterName + limit.key): namedLimiterKey().
 */
import crypto from 'node:crypto';
import { Cache, type Repository } from './cache';
import { config } from './config';
import { facade } from './container';
import { time } from './clock';
import { HTML_ENTITIES } from './data/strData';

/** Illuminate\Cache\RateLimiting\Limit. */
export class Limit {
    key: string;
    maxAttempts: number;
    decaySeconds: number;
    afterCallback: ((response: unknown) => boolean) | null = null;
    responseCallback: ((request: unknown, headers: Record<string, string>) => unknown) | null = null;

    constructor(key: string | number = '', maxAttempts = 60, decaySeconds = 60) {
        this.key = String(key);
        this.maxAttempts = maxAttempts;
        this.decaySeconds = decaySeconds;
    }

    static perSecond(maxAttempts: number, decaySeconds = 1): Limit {
        return new Limit('', maxAttempts, decaySeconds);
    }

    static perMinute(maxAttempts: number, decayMinutes = 1): Limit {
        return new Limit('', maxAttempts, 60 * decayMinutes);
    }

    /** Limit::perMinutes($decayMinutes, $maxAttempts): note the argument order. */
    static perMinutes(decayMinutes: number, maxAttempts: number): Limit {
        return new Limit('', maxAttempts, 60 * decayMinutes);
    }

    static perHour(maxAttempts: number, decayHours = 1): Limit {
        return new Limit('', maxAttempts, 3600 * decayHours);
    }

    static perDay(maxAttempts: number, decayDays = 1): Limit {
        return new Limit('', maxAttempts, 86400 * decayDays);
    }

    static none(): Unlimited {
        return new Unlimited();
    }

    by(key: unknown): this {
        this.key = key === null || key === undefined ? '' : String(key);
        return this;
    }

    after(callback: (response: unknown) => boolean): this {
        this.afterCallback = callback;
        return this;
    }

    response(callback: (request: unknown, headers: Record<string, string>) => unknown): this {
        this.responseCallback = callback;
        return this;
    }

    /** Used when two limits of one limiter share a key. */
    fallbackKey(): string {
        const prefix = this.key ? `${this.key}:` : '';
        return `${prefix}attempts:${this.maxAttempts}:decay:${this.decaySeconds}`;
    }
}

export class GlobalLimit extends Limit {
    constructor(maxAttempts: number, decaySeconds = 60) {
        super('', maxAttempts, decaySeconds);
    }
}

/** Limit::none(): the throttle middleware lets the request through uncounted. */
export class Unlimited extends GlobalLimit {
    constructor() {
        super(Number.MAX_SAFE_INTEGER);
    }
}

export type LimiterCallback = (...args: never[]) => unknown;

const limitersKey = Symbol.for('serveros.rateLimiter.limiters');
const g = globalThis as unknown as Record<symbol, Map<string, LimiterCallback>>;
const limiters: Map<string, LimiterCallback> = (g[limitersKey] ??= new Map());

const ENTITY_RE = new RegExp(
    Object.keys(HTML_ENTITIES)
        .map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('|'),
    'gu',
);

/** htmlentities($s) with ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML401, UTF-8, double-encoding. */
export function htmlentities(value: string): string {
    return value.replace(ENTITY_RE, (c) => HTML_ENTITIES[c]);
}

/** RateLimiter::cleanRateLimiterKey(). */
export function cleanRateLimiterKey(key: string): string {
    return htmlentities(key).replace(/&([a-z])[a-z]+;/gi, '$1');
}

/** ThrottleRequests' key for a named limiter's limit: md5($limiterName.$limit->key). */
export function namedLimiterKey(limiterName: string, limitKey: string): string {
    return crypto.createHash('md5').update(limiterName + limitKey, 'utf8').digest('hex');
}

/** Illuminate\Cache\RateLimiter. */
export class RateLimiterService {
    constructor(private readonly cacheRepository: Repository | null = null) {}

    /** The cache the counters live in (resolved per call, so Cache fakes/stores apply). */
    protected cache(): Repository {
        return this.cacheRepository ?? Cache.store(config<string | null>('cache.limiter', null) ?? null);
    }

    /** RateLimiter::for($name, $callback): register a named limiter. */
    for(name: string, callback: LimiterCallback): this {
        limiters.set(String(name), callback);
        return this;
    }

    /**
     * RateLimiter::limiter($name): the callback, wrapped so that limits sharing a key
     * get their fallbackKey(). Undefined when no such limiter.
     */
    limiter(name: string): ((...args: unknown[]) => Promise<unknown>) | undefined {
        const callback = limiters.get(String(name));
        if (!callback) return undefined;
        return async (...args: unknown[]) => {
            const result = await (callback as (...a: unknown[]) => unknown)(...args);
            if (!Array.isArray(result)) return result;
            const keys = result.map((l: Limit) => l.key);
            const duplicates = new Set(keys.filter((k, i) => keys.indexOf(k) !== i));
            if (!duplicates.size) return result;
            for (const limit of result as Limit[]) if (duplicates.has(limit.key)) limit.key = limit.fallbackKey();
            return result;
        };
    }

    hasLimiter(name: string): boolean {
        return limiters.has(String(name));
    }

    /** Run the callback unless the key is over the limit; counts a hit when it runs. */
    async attempt<T>(key: string, maxAttempts: number, callback: () => T | Promise<T>, decaySeconds = 60): Promise<T | true | false> {
        if (await this.tooManyAttempts(key, maxAttempts)) return false;
        let result: T | true = await callback();
        if (result === null || result === undefined) result = true;
        await this.hit(key, decaySeconds);
        return result;
    }

    async tooManyAttempts(key: string, maxAttempts: number): Promise<boolean> {
        if ((await this.attempts(key)) >= maxAttempts) {
            if (await this.cache().has(cleanRateLimiterKey(key) + ':timer')) return true;
            await this.resetAttempts(key);
        }
        return false;
    }

    async hit(key: string, decaySeconds = 60): Promise<number> {
        return this.increment(key, decaySeconds);
    }

    async increment(key: string, decaySeconds = 60, amount = 1): Promise<number> {
        const k = cleanRateLimiterKey(key);
        const cache = this.cache();
        await cache.add(k + ':timer', time() + decaySeconds, decaySeconds);
        const added = await cache.add(k, 0, decaySeconds);
        const hits = Math.trunc(Number((await cache.increment(k, amount)) || 0));
        if (!added && hits === amount) await cache.put(k, amount, decaySeconds);
        return hits;
    }

    async decrement(key: string, decaySeconds = 60, amount = 1): Promise<number> {
        return this.increment(key, decaySeconds, amount * -1);
    }

    async attempts(key: string): Promise<number> {
        const value = await this.cache().get<unknown>(cleanRateLimiterKey(key), 0);
        return Number(value) || 0;
    }

    async resetAttempts(key: string): Promise<boolean> {
        return this.cache().forget(cleanRateLimiterKey(key));
    }

    /** Attempts left (the key is cleaned twice, as in Laravel). */
    async remaining(key: string, maxAttempts: number): Promise<number> {
        const attempts = await this.attempts(cleanRateLimiterKey(key));
        return Math.max(0, maxAttempts - attempts);
    }

    async retriesLeft(key: string, maxAttempts: number): Promise<number> {
        return this.remaining(key, maxAttempts);
    }

    async clear(key: string): Promise<void> {
        const k = cleanRateLimiterKey(key);
        await this.resetAttempts(k);
        await this.cache().forget(k + ':timer');
    }

    /** Seconds until the key resets (0 when it isn't limited). */
    async availableIn(key: string): Promise<number> {
        const timer = await this.cache().get<unknown>(cleanRateLimiterKey(key) + ':timer');
        return Math.max(0, Number(timer ?? 0) - time());
    }

    cleanRateLimiterKey(key: string): string {
        return cleanRateLimiterKey(key);
    }
}

/** The RateLimiter facade (container key 'rate_limiter'). */
export const RateLimiter = facade('rate_limiter', () => new RateLimiterService());
