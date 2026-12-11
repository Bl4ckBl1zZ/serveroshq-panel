/**
 * App\Support\Projects\Connections (app/Support/Projects/Connections.php): the templates a
 * project knows how to connect an app to, which template a deploy came from (by its commit,
 * the hash of the template's files), and the settings an app gets for one.
 */
import { createHash } from 'node:crypto';
import { phpJsonEncode, rawurlencode } from '@/server/httpClient/php';
import { app } from '@/server/laravel/container';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** PHP's (string) of a scalar. */
function str(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

export class Connections {
    static readonly KEY = 'App\\Support\\Projects\\Connections';

    static readonly TEMPLATES: Record<string, { kind: string; bridge: boolean }> = {
        postgres: { kind: 'database', bridge: true },
        mysql: { kind: 'database', bridge: true },
        mariadb: { kind: 'database', bridge: true },
        mongodb: { kind: 'database', bridge: true },
        redis: { kind: 'cache', bridge: true },
        valkey: { kind: 'cache', bridge: true },
        minio: { kind: 'storage', bridge: false },
        soketi: { kind: 'websockets', bridge: true },
    };

    static readonly DEFAULTS: Record<string, string> = {
        database: 'postgres',
        cache: 'valkey',
        storage: 'minio',
        websockets: 'soketi',
    };

    constructor(private readonly catalog: ServiceTemplateCatalog = ServiceTemplateCatalog.make()) {}

    static make(): Connections {
        return app.make<Connections>(Connections.KEY, () => new Connections());
    }

    templateOf(deploy: DaemonJob): string | null {
        const command = isRecord(deploy.command) ? deploy.command : {};
        const job = isRecord(command.job) ? command.job : {};
        const commit = str(job.commit ?? '');
        for (const slug of Object.keys(Connections.TEMPLATES)) {
            const template = this.catalog.find(slug);
            if (template === null) continue;
            // json_encode of PHP's array: [] for no files, an object otherwise.
            const files = Object.keys(template.files).length === 0 ? [] : template.files;
            if (createHash('sha1').update(`${slug}\n${phpJsonEncode(files)}`).digest('hex') === commit) {
                return slug;
            }
        }

        return null;
    }

    /**
     * The settings that are a whole connection URL (DATABASE_URL, MONGODB_URI, REDIS_URL) of any
     * template: the link never sets one as a reference to a secret, so one the app holds as a
     * reference is its own.
     */
    urlSettings(): string[] {
        const names: string[] = [];
        for (const template of Object.keys(Connections.TEMPLATES)) {
            const settings = this.settings(template, (_key, fallback = '') => fallback, () => '\0url', '', '');
            names.push(...Object.keys(settings).filter((name) => settings[name] === '\0url'));
        }

        return [...new Set(names)];
    }

    /**
     * The settings an app needs to connect to it. One of its settings that points at a secret in
     * OpenBao (with `openBao`, the workspace has one connected) is passed on as that reference,
     * which the app's machine fetches when it deploys. A URL built from one is left out: the panel
     * never has the value to put in it. When nothing left holds the reference, as for MongoDB,
     * whose only setting is its URI, it's refused instead of giving the app nothing to connect
     * with, unless the app (`app`, its settings now) already holds each URL left out as a
     * reference of its own.
     *
     * @throws RuntimeException in words for the person connecting
     */
    env(template: string, spec: Record<string, unknown>, host: string, openBao = false, app: Record<string, unknown> = {}): Record<string, string> {
        const env: Record<string, string> = {};
        const raw = spec.env;
        if (isRecord(raw) || Array.isArray(raw)) {
            for (const [key, value] of Object.entries(raw)) env[key] = str(value);
        }
        const port = str(spec.port ?? env.PORT ?? '');
        const get = (key: string, fallback = '') => env[key] ?? fallback;
        const references: string[] = [];
        const url = (scheme: string, user: string, password: string, path = ''): string | null => {
            const held = openBao ? [user, password, path.replace(/^\/+/, '')].filter((value) => SecretReferences.isReference(value)) : [];
            if (held.length > 0) {
                references.push(...held);

                return null;
            }

            return `${scheme}://${rawurlencode(user)}:${rawurlencode(password)}@${host}:${port}${path}`;
        };

        const settings = this.settings(template, get, url, host, port);
        const given = Object.fromEntries(Object.entries(settings).filter((entry): entry is [string, string] => entry[1] !== null));
        const leftOut = Object.keys(settings).filter((name) => !(name in given));
        const uncovered = leftOut.filter((name) => !SecretReferences.isReference(app[name] ?? null));
        if (uncovered.length > 0 && !Object.values(given).some((value) => SecretReferences.isReference(value))) {
            // In English, like the link's other errors: it's stored on the link.
            const names = Object.keys(env)
                .filter((name) => references.includes(env[name]))
                .join(', ');
            const urls = uncovered.join(', ');
            throw new RuntimeException(
                `The database’s login (${names}) is kept in OpenBao, which ServerOS never reads, so it can’t build ${urls} for the app. Store the whole ${urls} in OpenBao and give the app a reference to it, or give the database a plain login.`,
            );
        }

        return given;
    }

    private settings(
        template: string,
        get: (key: string, fallback?: string) => string,
        url: (scheme: string, user: string, password: string, path?: string) => string | null,
        host: string,
        port: string,
    ): Record<string, string | null> {
        switch (template) {
            case 'postgres':
                return {
                    DATABASE_URL: url('postgres', get('POSTGRES_USER', 'postgres'), get('POSTGRES_PASSWORD'), `/${get('POSTGRES_DB', 'postgres')}`),
                    DB_CONNECTION: 'pgsql',
                    DB_HOST: host,
                    DB_PORT: port,
                    DB_DATABASE: get('POSTGRES_DB', 'postgres'),
                    DB_USERNAME: get('POSTGRES_USER', 'postgres'),
                    DB_PASSWORD: get('POSTGRES_PASSWORD'),
                };
            case 'mysql':
            case 'mariadb': {
                const prefix = template === 'mysql' ? 'MYSQL' : 'MARIADB';

                return {
                    DATABASE_URL: url('mysql', get(`${prefix}_USER`), get(`${prefix}_PASSWORD`), `/${get(`${prefix}_DATABASE`)}`),
                    DB_CONNECTION: template,
                    DB_HOST: host,
                    DB_PORT: port,
                    DB_DATABASE: get(`${prefix}_DATABASE`),
                    DB_USERNAME: get(`${prefix}_USER`),
                    DB_PASSWORD: get(`${prefix}_PASSWORD`),
                };
            }
            case 'mongodb':
                return { MONGODB_URI: url('mongodb', get('MONGO_USER'), get('MONGO_PASSWORD')) };
            case 'redis':
            case 'valkey': {
                const password = get(template === 'redis' ? 'REDIS_PASSWORD' : 'VALKEY_PASSWORD');

                return {
                    REDIS_URL: url('redis', '', password),
                    REDIS_HOST: host,
                    REDIS_PORT: port,
                    REDIS_PASSWORD: password,
                };
            }
            case 'minio':
                return {
                    AWS_ENDPOINT: `http://${host}:${port}`,
                    AWS_ACCESS_KEY_ID: get('MINIO_ROOT_USER'),
                    AWS_SECRET_ACCESS_KEY: get('MINIO_ROOT_PASSWORD'),
                    AWS_DEFAULT_REGION: 'us-east-1',
                    AWS_USE_PATH_STYLE_ENDPOINT: 'true',
                };
            case 'soketi':
                return {
                    PUSHER_APP_ID: get('APP_ID'),
                    PUSHER_APP_KEY: get('APP_KEY'),
                    PUSHER_APP_SECRET: get('APP_SECRET'),
                    PUSHER_HOST: host,
                    PUSHER_PORT: port,
                    PUSHER_SCHEME: 'http',
                };
            default:
                return {};
        }
    }
}
