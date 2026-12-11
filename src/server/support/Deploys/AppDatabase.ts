/**
 * App\Support\Deploys\AppDatabase (app/Support/Deploys/AppDatabase.php): the database an app
 * uses on its machine, so a deploy can snapshot it first: the one its settings point at
 * ('auto', from DATABASE_URL, DB_HOST and the like), one chosen by name, or none.
 */
import type { Machine } from '@/server/models/Machine';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { ServiceLabels } from './ServiceLabels';
import { isRecord, parseUrl, values } from './php';

type Service = Record<string, unknown>;

const URLS = ['DATABASE_URL', 'DB_URL', 'POSTGRES_URL', 'POSTGRESQL_URL', 'PG_URL', 'MYSQL_URL', 'MARIADB_URL'];

const HOSTS: [string, string, number | null][] = [
    ['DB_HOST', 'DB_PORT', null],
    ['PGHOST', 'PGPORT', 5432],
    ['POSTGRES_HOST', 'POSTGRES_PORT', 5432],
    ['MYSQL_HOST', 'MYSQL_PORT', 3306],
    ['MARIADB_HOST', 'MARIADB_PORT', 3306],
];

const isNumeric = (value: unknown): boolean =>
    typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(value);

const intval = (value: unknown): number => {
    const n = typeof value === 'number' ? value : parseFloat(String(value));
    return Number.isFinite(n) ? Math.trunc(n) : 0;
};

export class AppDatabase {
    static readonly phpClass = 'App\\Support\\Deploys\\AppDatabase';

    static candidates(machine: Machine): Service[] {
        return values((machine.inventory as Record<string, unknown> | null)?.services ?? []).filter(
            (s): s is Service =>
                isRecord(s) &&
                s.key !== undefined &&
                s.key !== null &&
                (isRecord(s.details) ? s.details.managed : null) === 'true' &&
                ['pg_dumpall', 'mysqldump'].includes(String((isRecord(s.details) ? s.details.backup : null) ?? '\0')),
        );
    }

    static detect(machine: Machine, env: Record<string, unknown>): Service | null {
        // A setting that points at a secret in OpenBao (bao://…) holds no address the panel can read.
        env = Object.fromEntries(Object.entries(env).filter(([, value]) => !SecretReferences.isReference(value)));
        const addresses: [string, number | null][] = [];
        for (const name of URLS) {
            const url = typeof env[name] === 'string' ? parseUrl(env[name] as string) : null;
            if (url !== null && url.host !== undefined) {
                const scheme = (url.scheme ?? '').toLowerCase();
                addresses.push([url.host, url.port ?? (scheme.includes('postgres') ? 5432 : scheme.includes('mysql') || scheme.includes('maria') ? 3306 : null)]);
            }
        }
        for (const [host, port, fallback] of HOSTS) {
            if (typeof env[host] === 'string' && env[host] !== '') {
                let base = fallback;
                if (base === null) {
                    const connection = String(env.DB_CONNECTION ?? '').toLowerCase();
                    base = ['pgsql', 'postgres', 'postgresql'].includes(connection) ? 5432 : ['mysql', 'mariadb'].includes(connection) ? 3306 : null;
                }
                addresses.push([env[host] as string, isNumeric(env[port]) ? intval(env[port]) : base]);
            }
        }

        for (const [host, port] of addresses) {
            for (const candidate of AppDatabase.candidates(machine)) {
                const name = String(candidate.name ?? '').replace(/^\/+/, '');
                if (host.toLowerCase() === name.toLowerCase() || (port !== null && values(candidate.ports ?? []).map(intval).includes(port))) {
                    return candidate;
                }
            }
        }

        return null;
    }

    static setting(machine: Machine, app: string): string {
        const value = (machine.app_settings?.[app] as Record<string, unknown> | undefined)?.database ?? 'auto';
        return String(value);
    }

    static for(machine: Machine, app: string, env: Record<string, unknown>): Service | null {
        const setting = AppDatabase.setting(machine, app);
        if (setting === 'none') return null;
        if (setting === 'auto') return AppDatabase.detect(machine, Array.isArray(env) ? {} : env);

        return AppDatabase.candidates(machine).find((s) => ServiceLabels.identity(s) === setting) ?? null;
    }
}
