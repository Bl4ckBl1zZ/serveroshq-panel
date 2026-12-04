/** App\Jobs\PushGrafanaMetrics (ShouldQueue, 1 try): one metrics push to a Grafana account's OTLP endpoint. */
import { Integration } from '@/server/models/Integration';
import { Job } from '@/server/queue/Job';
import { GrafanaPush } from '@/server/support/Integrations/Grafana/GrafanaPush';

export class PushGrafanaMetrics extends Job {
    static override phpClass = 'App\\Jobs\\PushGrafanaMetrics';

    override tries: number | null = 1;
    override timeout: number | null = GrafanaPush.TIMEOUT + 15;

    constructor(public integrationId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const integration = await Integration.query().with('workspace').find(this.integrationId);
        if (integration !== null && integration.provider === 'grafana') await GrafanaPush.make().push(integration);
    }
}
