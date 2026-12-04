/**
 * App\Jobs\DiagnoseFix (app/Jobs/DiagnoseFix.php): the server agent looks into one
 * problem in the background. A RuntimeException's message is shown on the fix as it is.
 */
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { AgentFix } from '@/server/models/AgentFix';
import type { Machine } from '@/server/models/Machine';
import { Job } from '@/server/queue/Job';
import { CodedRuntimeException } from '@/server/support/Ai/php';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { FixDiagnoser } from '@/server/support/Fixes/FixDiagnoser';

export class DiagnoseFix extends Job {
    static override phpClass = 'App\\Jobs\\DiagnoseFix';

    override tries: number | null = 1;

    override timeout: number | null = 150;

    constructor(public fixId: number) {
        super();
        this.onQueue(String(config('services.groq.agent_queue', 'default') ?? ''));
    }

    override async handle(diagnoser: FixDiagnoser = new FixDiagnoser()): Promise<void> {
        const fix = await AgentFix.query().with('machine').find(this.fixId);
        if (fix === null || fix.state !== 'investigating') return;

        try {
            const machine = (await fix.related<Machine>('machine')) as Machine;
            if (machine.workspace_id !== fix.workspace_id) {
                throw new CodedRuntimeException('The machine moved to another workspace.');
            }
            await diagnoser.diagnose(fix);
        } catch (e) {
            if (!(e instanceof RuntimeException)) report(e);
            await fix
                .forceFill({
                    state: 'error',
                    error: e instanceof RuntimeException ? e.message : 'Something went wrong while the agent was looking.',
                    finished_at: now(),
                })
                .save();
        }
    }
}
