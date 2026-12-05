/**
 * App\Http\Controllers\DeploySourceController (app/Http/Controllers/DeploySourceController.php):
 * a zip of a project, uploaded in chunks, then turned into a Git repository the machine deploys.
 *
 *   start   POST {workspace}/machines/{machine}/sources                 workspace.sources.start   #[NotAudited]
 *   chunk   POST {workspace}/machines/{machine}/sources/{token}/chunk   workspace.sources.chunk   #[NotAudited]
 *   finish  POST {workspace}/machines/{machine}/sources/{token}/finish  workspace.sources.finish  #[NotAudited]
 */
import fs from 'node:fs';
import path from 'node:path';
import { Gate } from '@/server/auth/gate';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { ValidationException } from '@/server/laravel/validation';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DeploySourcePacker } from '@/server/support/DeploySources/DeploySourcePacker';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';

const STAGES = 'Stages an upload; the deploy that uses it is recorded, naming the file';

export const audit: ControllerAudit = {
    start: NotAudited(STAGES),
    chunk: NotAudited(STAGES),
    finish: NotAudited(STAGES),
};

export const start: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorize(workspace, machine);

    const data = await req.validate(
        {
            filename: ['required', 'string', 'max:255', 'regex:/\\.zip$/i'],
            size: ['required', 'integer', 'min:1', `max:${DeploySource.MAX_BYTES}`],
        },
        {
            'filename.regex': 'Upload a .zip of your project folder.',
            'size.max': 'That zip is over 1 GB. Leave out node_modules and build folders.',
        },
    );

    const userId = (req.user<User>() as User).id;
    const source = await Cache.lock(`deploy-sources:user:${userId}`, 10).block(5, () =>
        Cache.lock(`deploy-sources:workspace:${workspace.id}`, 10).block(5, () => stage(workspace, userId, String(data.filename), Math.trunc(Number(data.size)))),
    );
    fs.mkdirSync(source.directory(), { recursive: true });

    return json({ id: source.token, chunk: DeploySource.CHUNK_BYTES }, 201);
};

export const chunk: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorize(workspace, machine);
    const token = req.routeParameter<string>('token');
    const staged = await uploading(workspace, token);

    const offset = phpInt(req.query.offset ?? '-1');
    const body = req.getContentBytes();

    // One chunk at a time, so a retry at the same offset can't append twice.
    const response = await Cache.lock(`deploy-sources:${token}`, 60).get(async () => {
        const source = await uploading(workspace, token);
        if (offset !== source.received) {
            return json({ message: 'Out of order.', received: source.received }, 409);
        }
        if (body.length === 0 || body.length > DeploySource.CHUNK_BYTES || source.received + body.length > source.size) {
            throw ValidationException.withMessages({ file: ['That upload got mixed up. Try again.'] });
        }

        fs.appendFileSync(source.zipPath(), body);
        await source.forceFill({ received: source.received + body.length }).save();

        return json({ received: source.received });
    });

    return response === false ? json({ message: 'Out of order.', received: staged.received }, 409) : response;
};

export const finish: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorize(workspace, machine);
    const source = await uploading(workspace, req.routeParameter<string>('token'));

    if (source.received !== source.size) {
        throw ValidationException.withMessages({ file: ['The upload didn’t finish. Try again.'] });
    }

    try {
        await DeploySourcePacker.make().pack(source);
    } catch (e) {
        if (e instanceof ValidationException) {
            await source.forceFill({ status: 'failed' }).save();
            fs.rmSync(source.directory(), { recursive: true, force: true });
        }
        throw e;
    }

    return json({
        ...(source.detection ?? {}),
        repo: source.repoUrl(),
        branch: source.filename,
        commit: source.commit,
        upload: { filename: source.filename, files: source.files, expiresAt: source.expires_at.toIso8601String() },
    });
};

async function stage(workspace: Workspace, userId: number, filename: string, size: number): Promise<DeploySource> {
    const recent = async (column: string, id: number): Promise<number> =>
        Math.trunc(
            Number(
                await DeploySource.query()
                    .where(column, id)
                    .where('created_at', '>', now().subHours(DeploySource.KEEP_HOURS))
                    .sum('size'),
            ),
        );
    if (Math.max(await recent('workspace_id', workspace.id), await recent('user_id', userId)) + size > DeploySource.DAILY_BYTES) {
        throw ValidationException.withMessages({ size: ['You’ve uploaded 5 GB of zips today, the most for a day. Try again tomorrow, or deploy from Git.'] });
    }

    const source = new DeploySource({
        token: Str.random(48),
        filename: path.basename(filename),
        size,
        expires_at: now().addHours(DeploySource.KEEP_HOURS),
    });
    source.workspace().associate(workspace);
    await source.forceFill({ user_id: userId }).save();

    // The column default ('uploading', 0), as the PHP model has after a fresh insert's refresh.
    return (await DeploySource.query().find(source.id)) ?? source;
}

async function authorize(workspace: Workspace, machine: Machine): Promise<void> {
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
}

async function uploading(workspace: Workspace, token: string): Promise<DeploySource> {
    const source = await DeploySource.query().where('workspace_id', workspace.id).where('token', token).where('status', 'uploading').first();
    abortIf(source === null || source.expires_at.isPast(), 404);

    return source!;
}

/** (int) of a query string value. */
function phpInt(value: unknown): number {
    const match = /^\s*[+-]?\d+/.exec(String(value));

    return match ? parseInt(match[0], 10) : 0;
}
