/**
 * App\Jobs\WriteMachineReadme (ShouldQueue, ShouldBeUnique per machine for
 * five minutes): build the machine's readme facts and have its words written,
 * unless they're already written for these facts.
 *
 * The words come from ReadmeWords::write. handle() lets a NotPortedError from
 * code another domain hasn't ported through instead of swallowing it like any
 * other failure (nothing it reaches throws one now).
 */
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { Machine } from '@/server/models/Machine';
import { MachineReadme } from '@/server/models/MachineReadme';
import type { Workspace } from '@/server/models/Workspace';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { Job } from '@/server/queue/Job';
import { ReadmeFacts } from '@/server/support/Machines/Readme/ReadmeFacts';
import { ReadmeWords, type Written } from '@/server/support/Machines/Readme/ReadmeWords';

export class WriteMachineReadme extends Job {
    static override phpClass = 'App\\Jobs\\WriteMachineReadme';

    static override shouldBeUnique = true;

    override tries: number | null = 1;

    override timeout: number | null = 150;

    override uniqueFor = 300;

    constructor(
        public machineId: number,
        public force = false,
    ) {
        super();
        this.onQueue(String(config('services.groq.agent_queue', 'default') ?? ''));
    }

    override uniqueId(): string {
        return String(this.machineId);
    }

    override async handle(facts: ReadmeFacts = new ReadmeFacts(), words: ReadmeWords = new ReadmeWords()): Promise<void> {
        const machine = await Machine.query().with('workspace').find(this.machineId);
        if (machine === null || machine.inventory == null) return;
        const readme = await MachineReadme.query().firstOrNew({ machine_id: machine.id });

        let hash: string;
        let written: Written;
        try {
            const found = await facts.build(machine);
            hash = ReadmeWords.hash(found);
            if (!this.force && readme.exists && readme.state === MachineReadme.READY && readme.facts_hash === hash) return;
            written = await words.write(await machine.related<Workspace>('workspace'), found);
        } catch (e) {
            if (e instanceof NotPortedError) throw e;
            report(e);
            if (readme.exists && readme.state === MachineReadme.WRITING) await readme.forceFill({ state: MachineReadme.READY }).save();

            return;
        }

        await readme
            .forceFill({
                state: MachineReadme.READY,
                facts_hash: hash,
                sections: written.sections,
                source: written.source,
                model: written.model,
                reason: written.reason,
                generated_at: now(),
            })
            .save();
    }
}
