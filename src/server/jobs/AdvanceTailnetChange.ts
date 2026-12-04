/**
 * App\Jobs\AdvanceTailnetChange (ShouldQueue, 1 try, 2 minutes): moves a tailnet change
 * (TailnetChanges) on one step and queues itself again for the next one.
 */
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { TailscaleChange } from '@/server/models/TailscaleChange';
import { Job } from '@/server/queue/Job';
import { TailnetChanges } from '@/server/support/Integrations/Tailscale/TailnetChanges';

export class AdvanceTailnetChange extends Job {
    static override phpClass = 'App\\Jobs\\AdvanceTailnetChange';

    override tries: number | null = 1;
    override timeout: number | null = 120;

    constructor(public changeId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const change = await TailscaleChange.query().find(this.changeId);
        if (change === null || !change.active()) return;
        const changes = TailnetChanges.make();

        let wait: number | null;
        try {
            wait = await changes.advance(change);
        } catch (e) {
            report(e);
            await changes.giveUp(change);

            return;
        }

        if (wait !== null) {
            await AdvanceTailnetChange.dispatch(change.id).delay(now().addSeconds(wait));
        }
    }
}
