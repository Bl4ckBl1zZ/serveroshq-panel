/**
 * App\Support\Logs\LogIngest (app/Support/Logs/LogIngest.php): a machine's `logs` envelope
 * into the workspace's log store, with levels, the daily allowance, muted services, and a
 * buffer while the workspace's own store is down.
 *
 *   await LogIngest.store(machine, { lines: [{ service, name, ts, stream, line, priority }] });
 */
import { Cache } from '@/server/laravel/cache';
import { connectionTransaction } from '@/server/db/connections';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { LogBuffer } from './LogBuffer';
import { LogCounts } from './LogCounts';
import { LogLevel } from './LogLevel';
import { LogQuota } from './LogQuota';
import { LogStore } from './LogStore';

export interface LogRow {
    machine_id: number;
    service_key: string;
    service: string;
    logged_at: number;
    level: string;
    stream: string;
    message: string;
}

const DOWN_SECONDS = 60;
const OK_SECONDS = 60;

const downKey = (workspaceId: number) => `log-store:${workspaceId}:down`;
const okKey = (workspaceId: number) => `log-store:${workspaceId}:ok`;

/** mb_strcut($s, 0, $bytes, 'UTF-8'): at most that many bytes, never splitting a character. */
export function mbStrcut(s: string, bytes: number): string {
    const buffer = Buffer.from(s, 'utf8');
    if (buffer.length <= bytes) return s;
    let end = bytes;
    while (end > 0 && (buffer[end] & 0xc0) === 0x80) end--;
    return buffer.subarray(0, end).toString('utf8');
}

/** PHP trim(). */
const phpTrim = (s: string) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

/** substr($s, 0, $n) on bytes, kept as a JS string (keys are ASCII in practice). */
function substrBytes(s: string, n: number): string {
    const buffer = Buffer.from(s, 'utf8');
    return buffer.length <= n ? s : buffer.subarray(0, n).toString('utf8');
}

function chunk<T>(list: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

export class LogIngest {
    static readonly MAX_LINES = 1000;

    static readonly MAX_MESSAGE = 8192;

    static readonly CHUNK = 250;

    static async store(machine: Machine, payload: Record<string, unknown>): Promise<number> {
        const lines = payload.lines ?? null;
        if (lines === null || typeof lines !== 'object') return 0;
        if (!(await MachinePolicies.for(machine)).logs) return 0;

        const nowMs = Date.now();
        const services = LogIngest.inventoryServices(machine);
        const muted = machine.log_muted_services ?? [];
        const rows: LogRow[] = [];

        const list = Array.isArray(lines) ? lines : Object.values(lines as Record<string, unknown>);
        for (const line of list.slice(0, LogIngest.MAX_LINES) as unknown[]) {
            if (line === null || typeof line !== 'object' || Array.isArray(line)) continue;
            const l = line as Record<string, unknown>;
            if (typeof l.service !== 'string' || typeof l.line !== 'string') continue;

            const message = mbStrcut(l.line, LogIngest.MAX_MESSAGE);
            if (phpTrim(message) === '') continue;

            const priority = Number.isInteger(l.priority) ? (l.priority as number) : null;
            const stream = ['stdout', 'stderr', 'journal'].includes(l.stream as string) ? (l.stream as string) : 'stdout';
            const at = Number.isInteger(l.ts) && Math.abs((l.ts as number) - nowMs) < 86_400_000 ? (l.ts as number) : nowMs;

            const key = substrBytes(l.service, 300);
            const name = typeof l.name === 'string' && l.name !== '' ? l.name : ((services[key]?.name as string | undefined) ?? key);
            if (muted.length > 0 && muted.includes(ServiceLabels.identity(services[key] ?? { key, name }))) continue;

            rows.push({
                machine_id: machine.id,
                service_key: key,
                service: Array.from(name).slice(0, 200).join(''),
                logged_at: at,
                level: LogLevel.detect(message, priority),
                stream,
                message,
            });
        }

        const workspace = await machine.related<Workspace | null>('workspace');
        let kept = rows;
        if (workspace !== null) kept = rows.slice(0, await LogQuota.take(workspace, rows.length));

        const connection = workspace === null ? LogStore.ours() : await LogStore.connection(workspace);
        if (workspace === null || connection === LogStore.ours()) {
            await connectionTransaction(connection, async () => {
                for (const part of chunk(kept, LogIngest.CHUNK)) await LogEntry.query().onConnection(connection).insert(part as never);
                await LogCounts.add(kept, connection);
            });

            return kept.length;
        }

        await LogIngest.storeOwn(workspace.id, connection, kept);

        return kept.length;
    }

    private static async storeOwn(workspaceId: number, connection: string, rows: LogRow[]): Promise<void> {
        if (rows.length === 0) return;
        if (await Cache.has(downKey(workspaceId))) {
            await LogBuffer.push(workspaceId, rows);

            return;
        }

        const chunks = chunk(rows, LogIngest.CHUNK);
        for (let i = 0; i < chunks.length; i++) {
            try {
                await LogIngest.write(connection, chunks[i]);
            } catch (e) {
                await LogBuffer.push(workspaceId, chunks.slice(i).flat());
                await LogIngest.failed(workspaceId, e);

                return;
            }
        }
        await LogIngest.answered(workspaceId);
    }

    static async write(connection: string, rows: LogRow[]): Promise<void> {
        await connectionTransaction(connection, async () => {
            await LogEntry.query().onConnection(connection).insert(rows as never);
            await LogCounts.add(rows, connection);
        });
    }

    static async answered(workspaceId: number): Promise<void> {
        await Cache.forget(downKey(workspaceId));
        if (await Cache.add(okKey(workspaceId), true, OK_SECONDS)) await LogStore.markOk(workspaceId);
    }

    static async failed(workspaceId: number, e: unknown): Promise<void> {
        await LogStore.markUnreachable(workspaceId, e);
        await Cache.forget(okKey(workspaceId));
        await Cache.put(downKey(workspaceId), true, DOWN_SECONDS);
    }

    private static inventoryServices(machine: Machine): Record<string, Record<string, unknown>> {
        const services: Record<string, Record<string, unknown>> = {};
        const inventory = (machine.inventory ?? null) as { services?: unknown } | null;
        const list = inventory?.services;
        for (const service of Array.isArray(list) ? list : []) {
            if (service !== null && typeof service === 'object' && typeof service.key === 'string' && typeof service.name === 'string') {
                services[service.key] = service as Record<string, unknown>;
            }
        }

        return services;
    }
}
