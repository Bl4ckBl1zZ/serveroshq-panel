/**
 * Hash facade (Illuminate\Hashing\BcryptHasher, Laravel's default driver).
 * Produces `$2y$` hashes like PHP's password_hash and verifies them with
 * password_verify semantics. Rounds come from config('hashing.bcrypt.rounds')
 * = BCRYPT_ROUNDS (12; 4 in tests).
 *
 * HASH_VERIFY (config('hashing.bcrypt.verify'), default true): checking against a
 * hash password_get_info() doesn't call bcrypt throws, as in Laravel. PHP only
 * calls `$2y$` bcrypt: `$2a$`/`$2b$` throw too (pinned by the oracle fixture).
 *
 * The sync variants exist for the `hashed` model cast (set on assignment, like
 * Eloquent); prefer `make()`/`check()` (async) in request code.
 *
 *   await Hash.make('secret')               // '$2y$12$...'
 *   await Hash.check('secret', user.password)
 */
import bcrypt from 'bcryptjs';
import { config } from './config';
import { envInt } from './env';
import { boolval } from './php';

export interface HashOptions {
    rounds?: number;
}

function rounds(options: HashOptions = {}): number {
    if (options.rounds !== undefined) return options.rounds;
    const configured = config<unknown>('hashing.bcrypt.rounds', null);
    const n = configured === null || configured === undefined ? envInt('BCRYPT_ROUNDS', 12) : Number(configured);
    return Number.isFinite(n) ? n : 12;
}

const toNode = (hash: string) => (hash.startsWith('$2y$') ? '$2b$' + hash.slice(4) : hash);
const toPhp = (hash: string) => (hash.startsWith('$2b$') ? '$2y$' + hash.slice(4) : hash);

/** password_get_info(): what PHP recognises. */
export function info(hash: string): { algo: string | null; algoName: string; options: Record<string, number> } {
    if (/^\$2y\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash)) return { algo: '2y', algoName: 'bcrypt', options: { cost: Number(hash.slice(4, 6)) } };
    const argon = /^\$(argon2id?)\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(hash);
    if (argon) return { algo: argon[1], algoName: argon[1], options: { memory_cost: Number(argon[2]), time_cost: Number(argon[3]), threads: Number(argon[4]) } };
    return { algo: null, algoName: 'unknown', options: {} };
}

/** password_get_info()['algoName'] === 'bcrypt' (only `$2y$`, like PHP). */
export function isBcrypt(hash: string): boolean {
    return info(hash).algoName === 'bcrypt';
}

/** Hash::isHashed: any password_hash() format PHP recognises (bcrypt `$2y$` or argon). */
export function isHashed(value: string): boolean {
    return info(value).algo !== null;
}

function assertLength(value: string): void {
    const limit = config<number | string | null>('hashing.bcrypt.limit', null);
    if (limit !== null && limit !== undefined && limit !== '' && Buffer.byteLength(value, 'utf8') > Number(limit)) {
        throw new Error(`Value is too long to hash. Value must be less than ${limit} bytes.`);
    }
}

export function makeSync(value: string, options: HashOptions = {}): string {
    assertLength(value);
    return toPhp(bcrypt.hashSync(value, rounds(options)));
}

export async function make(value: string, options: HashOptions = {}): Promise<string> {
    assertLength(value);
    return toPhp(await bcrypt.hash(value, rounds(options)));
}

/** True when the value may be checked; throws under HASH_VERIFY for non-bcrypt hashes. */
function canCheck(hash: string | null | undefined): hash is string {
    if (hash === null || hash === undefined || String(hash) === '') return false;
    if (boolval(config<unknown>('hashing.bcrypt.verify', true)) && !isBcrypt(hash)) {
        throw new Error('This password does not use the Bcrypt algorithm.');
    }
    return true;
}

/** password_verify for the bcrypt variants; argon hashes can't be verified here (false). */
function verifiable(hash: string): boolean {
    return /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash);
}

export function checkSync(value: string, hash: string | null | undefined): boolean {
    if (!canCheck(hash)) return false;
    return verifiable(hash) && bcrypt.compareSync(value, toNode(hash));
}

export async function check(value: string, hash: string | null | undefined): Promise<boolean> {
    if (!canCheck(hash)) return false;
    return verifiable(hash) && bcrypt.compare(value, toNode(hash));
}

/** password_needs_rehash(PASSWORD_BCRYPT, cost): true unless a `$2y$` hash with the configured cost. */
export function needsRehash(hash: string, options: HashOptions = {}): boolean {
    const i = info(hash);
    if (i.algoName !== 'bcrypt') return true;
    return i.options.cost !== rounds(options);
}

/** Hash facade object, for code ported as `Hash::make(...)`. */
export const Hash = { make, makeSync, check, checkSync, needsRehash, isHashed, info };
