/**
 * Helpers the apps-deploy tests share: the gateway config the PHP tests set inline, the jobs
 * sent to it (decoded from the recorded /commands bodies), and the workspace owner.
 */
import { Http, type FakeValue, type Request as ClientRequest } from '@/server/httpClient';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { config } from '@tests/harness';

/** config()->set('daemon.*') + Http::fake(['127.0.0.1:8090/*' => ...], plus any other fakes). */
export function fakeGateway(extra: Record<string, FakeValue> = {}, settings: Record<string, unknown> = {}): void {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret', ...settings });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202), ...extra });
}

export const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

/** Every request to .../commands, in order. */
export function commandRequests(): ClientRequest[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'));
}

/** `command.job` of every command sent. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sentJobs(): Record<string, any>[] {
    return commandRequests().map((request) => JSON.parse(request.body()).command.job);
}

/** The last job sent, or null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lastSentJob(): Record<string, any> | null {
    const jobs = sentJobs();
    return jobs.length === 0 ? null : jobs[jobs.length - 1];
}

/** The first job sent, or null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function firstSentJob(): Record<string, any> | null {
    return sentJobs()[0] ?? null;
}

/** POST /api/gateway/machines/{uid}/ingest with a job_update. */
export async function jobUpdate(uid: string, id: string, payload: Record<string, unknown>): Promise<void> {
    const { postJson } = await import('@tests/harness');
    (
        await postJson(
            `/api/gateway/machines/${uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: id, ...payload } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

/** new ZipArchive + addFromString(...) for each entry: a deflated zip, in order. */
export async function makeZip(entries: Record<string, string | Buffer>): Promise<Buffer> {
    const { crc32, deflateRawSync } = await import('node:zlib');
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, body] of Object.entries(entries)) {
        const data = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
        const packed = deflateRawSync(data);
        const nameBytes = Buffer.from(name, 'utf8');
        const crc = crc32(data);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        locals.push(local, nameBytes, packed);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE((3 << 8) | 20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, nameBytes);

        offset += 30 + nameBytes.length + packed.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(entries).length, 8);
    end.writeUInt16LE(Object.keys(entries).length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);

    return Buffer.concat([...locals, directory, end]);
}
