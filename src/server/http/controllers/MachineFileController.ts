/**
 * App\Http\Controllers\MachineFileController (app/Http/Controllers/MachineFileController.php).
 *
 *   store  POST {workspace}/machines/{machine}/files        workspace.machines.files.store  #[Audited]
 *   show   GET  {workspace}/machines/{machine}/files/{job}  workspace.machines.files.show
 */
import { Gate } from '@/server/auth/gate';
import { Rule } from '@/server/laravel/validation';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { FileJobs } from '@/server/support/Files/FileJobs';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited };

const tooBig = (): string => `Files over ${FileJobs.MAX_WRITE_BYTES / 1024} KB can’t be saved from the panel yet.`;

/** base64_decode($s, true): null when a character is outside the alphabet. */
function strictBase64Decode(s: string): Buffer | null {
    const stripped = s.replace(/[\t\n\r ]/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(stripped)) return null;
    const data = stripped.replace(/=+$/, '');
    if (data.length % 4 === 1) return null;
    return Buffer.from(data, 'base64');
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const user = req.user<User>() as User;
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate(
        {
            op: ['required', Rule.in(Object.keys(FileJobs.OPS))],
            path: ['required', 'string', 'max:4096', 'starts_with:/', 'not_regex:#(^|/)\\.\\.?(/|$)#', 'not_regex:/[\\x00\\n\\r]/'],
            content: ['required_if:op,write', 'nullable', 'string', `max:${Math.ceil((FileJobs.MAX_WRITE_BYTES * 4) / 3 + 4)}`],
        },
        {
            'path.not_regex': 'Use a full path, without . or .. in it.',
            'content.max': tooBig(),
        },
    );

    const console = new ConsoleLock(req.session());
    if (data.op !== 'list' && (await console.requiresSetup(user))) {
        return json({ error: 'Turn on two-factor authentication to open and change files.', code: 'two_factor_required' }, 403);
    }
    if (data.op !== 'list' && !(await console.isUnlocked(user))) {
        return json({ error: 'Unlock with a two-factor code first.', code: 'console_locked' }, 423);
    }

    const rawPath = String(data.path);
    const path = rawPath === '/' ? '/' : rawPath.replace(/\/+$/, '');
    const [kind, type] = FileJobs.OPS[String(data.op)];
    const job: Record<string, unknown> = { type, path };

    if (data.op === 'write') {
        const bytes = strictBase64Decode(String(data.content ?? ''));
        if (bytes === null) {
            return json({ errors: { content: ['That file couldn’t be read.'] } }, 422);
        }
        if (bytes.length > FileJobs.MAX_WRITE_BYTES) {
            return json({ errors: { content: [tooBig()] } }, 422);
        }
        job.content_b64 = data.content;
    }

    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine);
    if (reason !== null) {
        return json({ error: reason }, 409);
    }

    let record: DaemonJob;
    try {
        record = await queue.queue(machine, user, kind, job, null, 60);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }

    return json({ jobId: record.id, state: 'queued' }, 202);
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = String(req.routeParameter<string>('job'));
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const record = await DaemonJob.query()
        .where('machine_id', machine.id)
        .where('user_id', (req.user<User>() as User).id)
        .whereIn('kind', FileJobs.KINDS)
        .whereKey(job)
        .firstOrFail();

    const finished = record.finished_at != null;

    return json({
        state: record.isStale() ? 'timed_out' : record.state,
        result: finished && record.state === 'succeeded' ? await FileJobs.deliver(record) : null,
        error: record.error == null ? null : { message: explain(record) },
    });
};

function explain(job: DaemonJob): string {
    const error = (job.error ?? {}) as Record<string, unknown>;
    const message = String(error.message ?? 'The machine couldn’t do that.');
    const spec = ((job.command as Record<string, unknown> | null)?.job ?? {}) as Record<string, unknown>;
    const path = String(spec.path ?? '');

    return /outside (the )?(permitted|directories ServerOS may reach)/.test(message)
        ? `ServerOS can’t reach ${path}. It can only open the folders of services it runs or has adopted.`
        : message;
}
