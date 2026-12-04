/**
 * App\Http\Controllers\DomainCheckController (app/Http/Controllers/DomainCheckController.php):
 * whether a domain points at the machine yet, for the deploy dialog and the app page.
 *
 *   __invoke  POST {workspace}/machines/{machine}/domain-check  workspace.machines.domain-check  #[NotAudited]
 */
import { Gate } from '@/server/auth/gate';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { DomainCheck } from '@/server/support/Domains/DomainCheck';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { __invoke: NotAudited('A check; nothing changes') };

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate({
        domain: ['required', 'string', 'max:253', `regex:${DeployRequest.DOMAIN_PATTERN}`],
        wildcard: ['sometimes', 'boolean'],
    });
    const domain = String(data.domain);
    const check = DomainCheck.make();
    const dns = CloudflareDns.make();

    const result: Record<string, unknown> = { ...(await check.check(machine, domain)), cloudflare: await dns.checkInfo(machine, domain) };
    if (req.boolean('wildcard')) {
        result.wildcard = { ...(await check.checkWildcard(machine, domain)), cloudflare: await dns.checkInfo(machine, '*.' + domain.toLowerCase()) };
    }

    return json(result);
};
