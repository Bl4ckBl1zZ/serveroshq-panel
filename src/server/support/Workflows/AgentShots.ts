/**
 * App\Support\Workflows\AgentShots (app/Support/Workflows/AgentShots.php): screenshots an
 * agent took of what it changed, sent back in its log. Kept on the public disk under names
 * nobody can guess, so they show in the pull request on GitHub and on the agent's page.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { rtrim as phpRtrim, trim as phpTrim } from '@/server/laravel/php';
import { Str } from '@/server/laravel/str';
import { inspectFile } from '@/server/laravel/validation/files';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import { Storage } from '@/server/storage';
import { mbSubstr, toInt } from '@/server/support/Ai/php';
import { AgentSpec } from './AgentSpec';

interface Shot {
    name: string;
    sha: string;
    count: number;
    parts: string[];
}

export class AgentShots {
    static readonly MAX_BYTES = 400_000;

    /** The screenshots in the job's log that came back whole and are images. */
    static async read(job: DaemonJob): Promise<{ name: string; bytes: Buffer; ext: string }[]> {
        const shots: Shot[] = [];
        let current: Shot | null = null;
        const log = Array.isArray(job.log) ? job.log : Object.values(job.log ?? {});
        for (const raw of log) {
            if (typeof raw !== 'string') continue;
            const line = phpRtrim(raw);
            if (line.startsWith(AgentSpec.SHOT)) {
                if (current !== null) shots.push(current);
                const head = phpTrim(line.slice(AgentSpec.SHOT.length)).split(/[ \t\n\r\v\f]+/);
                current = head.length === 3 ? { name: head[0], sha: head[1], count: toInt(head[2]), parts: [] } : null;
            } else if (current !== null && line.startsWith(AgentSpec.SHOT_PART)) {
                current.parts.push(phpTrim(line.slice(AgentSpec.SHOT_PART.length)));
            }
        }
        if (current !== null) shots.push(current);

        const read: { name: string; bytes: Buffer; ext: string }[] = [];
        for (const shot of shots.slice(0, AgentSpec.MAX_SHOTS)) {
            const payload = shot.parts.join('');
            const hash = createHash('sha256').update(payload).digest('hex');
            if (shot.parts.length !== shot.count || shot.sha.length !== hash.length || !timingSafeEqual(Buffer.from(shot.sha), Buffer.from(hash))) continue;
            if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) continue;
            const bytes = Buffer.from(payload, 'base64');
            if (bytes.length > AgentShots.MAX_BYTES) continue;
            const info = await inspectFile({ name: shot.name, type: '', size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
            const ext = info.mimeType === 'image/jpeg' ? 'jpg' : info.mimeType === 'image/png' ? 'png' : null;
            const [w, h] = info.dimensions ?? [0, 0];
            if (ext === null || w < 1 || h < 1 || w > 4000 || h > 16000) continue;
            const base = shot.name.split('/').pop() ?? '';
            const dot = base.lastIndexOf('.');
            const filename = dot > 0 ? base.slice(0, dot) : base;
            const name = phpTrim(filename.replace(/[^A-Za-z0-9]+/g, ' ')) || 'Screenshot';
            read.push({ name: mbSubstr(name, 0, 60), bytes, ext });
        }

        return read;
    }

    /** Keeps the job's screenshots for the run, and says where they are. */
    static async keep(run: WorkflowRun, job: DaemonJob): Promise<{ name: string; url: string }[]> {
        const kept: { name: string; url: string }[] = [];
        for (const shot of await AgentShots.read(job)) {
            const path = AgentShots.folder(run) + '/' + Str.random(40) + '.' + shot.ext;
            await Storage.disk('public').put(path, shot.bytes);
            kept.push({ name: shot.name, url: Storage.disk('public').url(path) });
        }

        return kept;
    }

    static async forget(run: WorkflowRun): Promise<void> {
        await Storage.disk('public').deleteDirectory(AgentShots.folder(run));
    }

    private static folder(run: WorkflowRun): string {
        return `agent-shots/${run.id}`;
    }
}
