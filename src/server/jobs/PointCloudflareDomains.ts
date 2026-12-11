/**
 * App\Jobs\PointCloudflareDomains (ShouldQueue, 1 try, 2 minutes): keeps an app's
 * Cloudflare records in step with its deploys. Points new domains as a deploy is queued,
 * and follows up once a deploy or removal has finished on the machine.
 */
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { Job } from '@/server/queue/Job';
import { AppLoadBalancing } from '@/server/support/Deploys/LoadBalancing/AppLoadBalancing';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';

export class PointCloudflareDomains extends Job {
    static override phpClass = 'App\\Jobs\\PointCloudflareDomains';

    override tries: number | null = 1;

    override timeout: number | null = 120;

    constructor(
        public machineId: number,
        public service: string,
        public domains: string[] = [],
        public finishedJobId: string | null = null,
    ) {
        super();
    }

    static async afterJob(job: DaemonJob): Promise<void> {
        if (!['deploy', 'service_remove'].includes(job.kind) || typeof job.service !== 'string') return;
        const machine = await job.related<Machine>('machine');
        if (await CloudflareDns.make().connected(machine.workspace_id)) {
            await PointCloudflareDomains.dispatch(job.machine_id, job.service, [], job.id);
        }
    }

    override async handle(): Promise<void> {
        const dns = CloudflareDns.make();
        if (this.finishedJobId !== null) {
            const job = await DaemonJob.query().find(this.finishedJobId);
            if (job !== null) {
                if (typeof job.service === 'string' && AppLoadBalancing.usesMultiEntry(await job.related<Machine>('machine'), job.service)) return;
                await dns.jobFinished(job);
            }

            return;
        }

        const machine = await Machine.query().find(this.machineId);
        if (machine !== null && (await dns.connected(machine.workspace_id)) && !AppLoadBalancing.usesMultiEntry(machine, this.service)) {
            await dns.point(machine, this.service, this.domains);
        }
    }
}
