/**
 * App\Listeners\PointDomainsAtCloudflare: every deploy with a domain, from any path (the
 * dialog, a new domain, a push, MCP, a project environment, a preview), points the
 * domains whose zone is in a connected Cloudflare account at the machine.
 */
import type { DeployQueued } from '@/server/events/DeployQueued';
import { PointCloudflareDomains } from '@/server/jobs/PointCloudflareDomains';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';

export class PointDomainsAtCloudflare {
    static phpClass = 'App\\Listeners\\PointDomainsAtCloudflare';

    async handle(event: DeployQueued): Promise<void> {
        const domains = event.domains.filter((d): d is string => typeof d === 'string');
        const service = event.job.service;
        const workspaceId = event.machine.workspace_id as number;
        if (domains.length === 0 || typeof service !== 'string' || !(await CloudflareDns.make().connected(workspaceId))) return;

        await PointCloudflareDomains.dispatch(event.machine.id as number, service, domains);
    }
}
