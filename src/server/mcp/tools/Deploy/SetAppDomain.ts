/** App\Mcp\Tools\Deploy\SetAppDomain (set_app_domain). */
import { AppDomainChange } from '@/server/support/Deploys/AppDomainChange';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

type Bag = Record<string, unknown>;

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : v === null || v === undefined ? [] : [v]);
const bool = (v: unknown): boolean => !(v === false || v === 0 || v === '0' || v === 'false' || v === null || v === undefined || v === '');

export class SetAppDomain extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\SetAppDomain';
    protected readonly toolName = 'set_app_domain';
    private readonly deploys = Deploys.make();

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const given = await this.validate(args, {
            machine: ['required', Deploys.reference()],
            app: ['required', Deploys.reference()],
            domain: ['required', 'string', 'max:300'],
            wildcard: ['sometimes', 'boolean'],
            others: ['sometimes', 'array', 'max:' + AppDomainChange.MAX_OTHER_DOMAINS],
            'others.*': ['string', 'max:300'],
            move_settings: ['sometimes', 'boolean'],
            wait: Deploys.waitRules(),
        } as never);

        const machine = await context.machine(given.machine);
        const app = await Deploys.appName(context, machine, given.app);

        const data = await this.validate(
            { domain: DeployRequest.bareDomain(given.domain) },
            { domain: ['required', 'string', 'max:253', 'regex:' + DeployRequest.DOMAIN_PATTERN] } as never,
            { 'domain.regex': 'Enter a domain like app.example.com.' },
        );
        const domain = String(data.domain);

        const last = await AppDomainChange.liveDeployOf(machine, app);
        if (last === null) throw new ToolError('This service wasn’t deployed from code or an image.');
        const old = listOf(((last.command ?? {}) as Bag & { job?: Bag }).job?.domains);
        await this.deploys.requireAvailable(machine);

        const changed = await AppDomainChange.make().job(
            machine,
            last,
            domain,
            Object.hasOwn(given, 'wildcard') ? bool(given.wildcard) : null,
            Object.hasOwn(given, 'others') ? listOf(given.others) : null,
            bool(given.move_settings ?? true),
        );
        const wildcard = DeployRequest.isWildcard(changed.domains);

        let record = await this.deploys.deploy(context, machine, changed.job);
        record = await context.waitForJob(record, Math.trunc(Number(given.wait ?? 0)));

        return {
            jobId: record.id,
            state: record.state,
            machine: { id: machine.id, name: machine.name },
            app,
            domain,
            wildcard,
            domains: changed.domains,
            previousDomains: old,
            url: `https://${domain}`,
            movedSettings: changed.moved,
            job: await Present.job(record, 20),
            deploymentsUrl: context.url(`/machines/${machine.id}?job=${record.id}`),
            next:
                'It deploys as a fresh release and takes over once healthy; HTTPS starts once the domain’s DNS points at ' +
                (machine.ip_address || 'the machine') +
                ' (check_domain)' +
                (wildcard ? ', and every subdomain once a *.' + domain + ' record does too: each gets its certificate on its first visit' : '') +
                '. Follow it with get_job (id ' + record.id + ').',
        };
    }
}
