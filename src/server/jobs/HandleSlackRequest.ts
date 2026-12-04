/**
 * App\Jobs\HandleSlackRequest (Dispatchable, not queued): a Slack button press or
 * command, done once Slack has had its answer (dispatchAfterResponse).
 *
 *   await HandleSlackRequest.dispatchAfterResponse(HandleSlackRequest.COMMAND, fields);
 */
import { Job } from '@/server/queue/Job';
import { SlackRequests } from '@/server/support/Integrations/Slack/SlackRequests';

export class HandleSlackRequest extends Job {
    static override phpClass = 'App\\Jobs\\HandleSlackRequest';
    static override shouldQueue = false;

    static readonly INTERACTION = 'interaction';
    static readonly COMMAND = 'command';

    constructor(
        public readonly kind: string,
        public readonly data: Record<string, unknown>,
    ) {
        super();
    }

    override async handle(): Promise<void> {
        const requests = SlackRequests.make();
        if (this.kind === HandleSlackRequest.INTERACTION) await requests.interaction(this.data);
        else await requests.command(this.data);
    }
}
