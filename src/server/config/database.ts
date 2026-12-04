/**
 * config/database.php (connections merged over the framework's).
 * `options` on mysql/mariadb: PHP has pdo_mysql loaded, so it is
 * array_filter([Pdo\Mysql::ATTR_SSL_CA (1009) => MYSQL_ATTR_SSL_CA]).
 */
import { databasePath } from '@/server/laravel/paths';
import { boolval, strval } from '@/server/laravel/php';
import { Str } from '@/server/laravel/str';
import { env, type Cfg } from './helpers';

/** Pdo\Mysql::ATTR_SSL_CA. */
export const MYSQL_ATTR_SSL_CA = 1009;

function mysqlOptions(): Cfg | never[] {
    const ca = env('MYSQL_ATTR_SSL_CA');
    return boolval(ca) ? { [MYSQL_ATTR_SSL_CA]: ca } : [];
}

function mysqlLike(driver: 'mysql' | 'mariadb'): Cfg {
    return {
        driver,
        url: env('DB_URL'),
        host: env('DB_HOST', '127.0.0.1'),
        port: env('DB_PORT', '3306'),
        database: env('DB_DATABASE', 'laravel'),
        username: env('DB_USERNAME', 'root'),
        password: env('DB_PASSWORD', ''),
        unix_socket: env('DB_SOCKET', ''),
        charset: env('DB_CHARSET', 'utf8mb4'),
        collation: env('DB_COLLATION', 'utf8mb4_unicode_ci'),
        prefix: '',
        prefix_indexes: true,
        strict: true,
        engine: null,
        options: mysqlOptions(),
    };
}

function redisConnection(database: string, fallback: string): Cfg {
    return {
        url: env('REDIS_URL'),
        host: env('REDIS_HOST', '127.0.0.1'),
        username: env('REDIS_USERNAME'),
        password: env('REDIS_PASSWORD'),
        port: env('REDIS_PORT', '6379'),
        database: env(database, fallback),
        max_retries: env('REDIS_MAX_RETRIES', 3),
        backoff_algorithm: env('REDIS_BACKOFF_ALGORITHM', 'decorrelated_jitter'),
        backoff_base: env('REDIS_BACKOFF_BASE', 100),
        backoff_cap: env('REDIS_BACKOFF_CAP', 1000),
    };
}

const databaseConfig = (): Cfg => ({
    default: env('DB_CONNECTION', 'sqlite'),
    connections: {
        sqlite: {
            driver: 'sqlite',
            url: env('DB_URL'),
            database: env('DB_DATABASE', databasePath('database.sqlite')),
            prefix: '',
            foreign_key_constraints: env('DB_FOREIGN_KEYS', true),
            busy_timeout: env('DB_BUSY_TIMEOUT', 5000),
            journal_mode: env('DB_JOURNAL_MODE', 'wal'),
            synchronous: env('DB_SYNCHRONOUS', 'normal'),
            // IMMEDIATE takes the write lock as a transaction starts.
            transaction_mode: env('DB_TRANSACTION_MODE', 'DEFERRED'),
        },
        mysql: mysqlLike('mysql'),
        mariadb: mysqlLike('mariadb'),
        pgsql: {
            driver: 'pgsql',
            url: env('DB_URL'),
            host: env('DB_HOST', '127.0.0.1'),
            port: env('DB_PORT', '5432'),
            database: env('DB_DATABASE', 'laravel'),
            username: env('DB_USERNAME', 'root'),
            password: env('DB_PASSWORD', ''),
            charset: env('DB_CHARSET', 'utf8'),
            prefix: '',
            prefix_indexes: true,
            search_path: 'public',
            sslmode: env('DB_SSLMODE', 'prefer'),
        },
        sqlsrv: {
            driver: 'sqlsrv',
            url: env('DB_URL'),
            host: env('DB_HOST', 'localhost'),
            port: env('DB_PORT', '1433'),
            database: env('DB_DATABASE', 'laravel'),
            username: env('DB_USERNAME', 'root'),
            password: env('DB_PASSWORD', ''),
            charset: env('DB_CHARSET', 'utf8'),
            prefix: '',
            prefix_indexes: true,
        },
    },
    migrations: {
        table: 'migrations',
        update_date_on_publish: true,
    },
    redis: {
        client: env('REDIS_CLIENT', 'phpredis'),
        options: {
            cluster: env('REDIS_CLUSTER', 'redis'),
            prefix: env('REDIS_PREFIX', Str.slug(strval(env('APP_NAME', 'laravel'))) + '-database-'),
            persistent: env('REDIS_PERSISTENT', false),
        },
        default: redisConnection('REDIS_DB', '0'),
        cache: redisConnection('REDIS_CACHE_DB', '1'),
    },
});

export default databaseConfig;
