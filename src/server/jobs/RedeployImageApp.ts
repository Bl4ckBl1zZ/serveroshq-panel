/**
 * App\Jobs\RedeployImageApp (app/Jobs/RedeployImageApp.php; ShouldQueue, 1 try, 2 minutes):
 * redeploys an app whose Docker Hub tag was pushed, when it's still set to.
 */
import { DockerHubApp } from '@/server/models/DockerHubApp';
import { Job } from '@/server/queue/Job';
import { DockerHubApps } from '@/server/support/Integrations/DockerHub/DockerHubApps';

export class RedeployImageApp extends Job {
    static override phpClass = 'App\\Jobs\\RedeployImageApp';

    override tries: number | null = 1;

    override timeout: number | null = 120;

    constructor(
        public appId: number,
        public tag: string,
    ) {
        super();
    }

    override async handle(): Promise<void> {
        const row = (await DockerHubApp.query().with('machine.workspace').find(this.appId)) as DockerHubApp | null;
        if (row === null || !row.redeploy_on_push || row.tag !== this.tag) return;

        await DockerHubApps.make().pushed(row);
    }
}
