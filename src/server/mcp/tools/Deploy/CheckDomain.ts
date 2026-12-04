/** App\Mcp\Tools\Deploy\CheckDomain (check_domain). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { DomainCheck, type DomainCheckResult } from '@/server/support/Domains/DomainCheck';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import type { McpContext } from '../../McpContext';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

const bool = (v: unknown): boolean => !(v === false || v === 0 || v === '0' || v === 'false' || v === null || v === undefined || v === '');

export class CheckDomain extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\CheckDomain';
    protected readonly toolName = 'check_domain';

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMachines;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const given = await this.validate(args, { machine: ['required', Deploys.reference()], domain: ['required', 'string', 'max:300'], wildcard: ['sometimes', 'boolean'] } as never);
        const machine = await context.machine(given.machine);

        const data = await this.validate(
            { domain: DeployRequest.bareDomain(given.domain) },
            { domain: ['required', 'string', 'max:253', 'regex:' + DeployRequest.DOMAIN_PATTERN] } as never,
            { 'domain.regex': 'Enter a domain like app.example.com.' },
        );
        const domain = String(data.domain);
        const check = DomainCheck.make();

        const result = await check.check(machine, domain);
        const cloudflare = await CloudflareDns.make().checkInfo(machine, domain);
        const answer: Record<string, unknown> = {
            machine: { id: machine.id, name: machine.name },
            ...result,
            cloudflare,
            advice:
                cloudflare !== null && result.status !== 'ready'
                    ? `${domain} is in the Cloudflare account ${String(cloudflare.account)} connected to this workspace: ServerOS points it at ${machine.name} itself as the app deploys.`
                    : CheckDomain.advice(result, machine.name),
        };

        if (bool(given.wildcard ?? false)) {
            const wildcard = await check.checkWildcard(machine, domain);
            answer.wildcard = { ...wildcard, advice: CheckDomain.advice(wildcard, machine.name, 'Every subdomain') };
        }

        return answer;
    }

    private static advice(result: DomainCheckResult, machine: string, subject: string | null = null): string {
        const record = result.record;
        subject ??= result.domain;
        switch (result.status) {
            case 'ready':
                return (record?.type ?? null) === 'CNAME'
                    ? `${subject} is on Cloudflare, in front of ${machine}’s Cloudflare Tunnel, which does HTTPS. The tunnel also needs a route for it (a published application with the service URL http://localhost:80), in Cloudflare Zero Trust.`
                    : `${subject} points to ${machine}. HTTPS is set up as it deploys.`;
            case 'missing':
                return `No DNS record for ${result.domain} yet.` + (record ? ` Add ${record.type} ${record.name} → ${record.value} where the domain is managed.` : ' The machine has no known IP address to point it at.');
            case 'proxied':
                return 'It’s behind Cloudflare’s proxy, which blocks the certificate. Set the record to DNS only (grey cloud)' + (record ? `: ${record.type} ${record.name} → ${record.value}.` : '.');
            default:
                return 'It points to ' + result.found.join(', ') + ', not this machine.' + (record ? ` Change the record to ${record.type} ${record.name} → ${record.value}.` : '');
        }
    }
}
