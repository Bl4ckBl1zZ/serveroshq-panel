/**
 * vendor/laravel/framework/config/hashing.php: the app has no config/hashing.php,
 * so the framework default applies (bcrypt, BCRYPT_ROUNDS, HASH_VERIFY).
 * Note `rounds` is the raw env value (a string when BCRYPT_ROUNDS is set), as in PHP.
 */
import { env, type Cfg } from './helpers';

const hashingConfig = (): Cfg => ({
    driver: env('HASH_DRIVER', 'bcrypt'),
    bcrypt: {
        rounds: env('BCRYPT_ROUNDS', 12),
        verify: env('HASH_VERIFY', true),
        limit: env('BCRYPT_LIMIT', null),
    },
    argon: {
        memory: env('ARGON_MEMORY', 65536),
        threads: env('ARGON_THREADS', 1),
        time: env('ARGON_TIME', 4),
        verify: env('HASH_VERIFY', true),
    },
    rehash_on_login: true,
});

export default hashingConfig;
