/**
 * App\Mcp\McpContext (app/Mcp/McpContext.php): who an MCP (or /api/v1, or Ask AI) call is
 * for, and the lookups tools share (machine and service by id, name or label).
 *
 * Async where PHP lazy-loads: can(), require(), client(), machine(), service(), services(),
 * describeService(), record(), within(), waitForJob().
 */
import { sql } from 'kysely';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import { Workspace, type WorkspaceAccess } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ContainerNames } from '@/server/support/Deploys/ContainerNames';
import { HostControl } from '@/server/support/Deploys/HostControl';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { Scopes } from './Scopes';
import { ToolError } from './ToolError';

type Service = Record<string, unknown>;

/**
 * StatusReport::friendlyName() (app/Support/StatusPages/StatusReport.php, owned by fleet-core):
 * a container or unit name as people say it. A copy, so MCP doesn't wait on the status page port.
 */
export function friendlyName(name: string): string {
    let n = AppReleases.parse(name)?.app ?? name;
    n = n.replace(/^serveros-/, '').replace(/\.service$/, '').replace(/-\d+$/, '');
    const parts = n.split('-');
    if (parts.length > 1 && parts.slice(0, -1).includes(parts[parts.length - 1])) parts.pop();
    // ucwords(): upper-case the first letter after whitespace.
    return parts
        .join('-')
        .replace(/[-_]/g, ' ')
        .replace(/(^|[ \t\r\n\f\v])([a-z])/g, (_, space: string, letter: string) => space + letter.toUpperCase());
}

export class McpContext {
    static phpClass = 'App\\Mcp\\McpContext';

    static readonly FINISHED = ['succeeded', 'failed', 'cancelled', 'timed_out', 'refused'];
    static readonly MAX_WAIT_SECONDS = 25;

    tool: string | null = null;
    callId: string | null = null;
    private access: WorkspaceAccess | null = null;

    constructor(
        readonly workspace: Workspace,
        readonly user: User,
        readonly token: McpToken | null = null,
        readonly via: string = 'mcp',
        private readonly grantedScopes: string[] | null = null,
    ) {}

    startCall(tool: string): void {
        this.tool = tool;
        this.callId = Str.uuid();
        this.access = null;
    }

    scopes(): string[] {
        return this.token?.scopes ?? this.grantedScopes ?? [...Scopes.ALL];
    }

    allows(scope: string): boolean {
        return this.scopes().includes(scope);
    }

    async can(permission: WorkspacePermission): Promise<boolean> {
        this.access ??= await this.workspace.accessOf(this.user);
        return Workspace.grants(this.access, permission);
    }

    async require(permission: WorkspacePermission): Promise<void> {
        if (!(await this.can(permission))) {
            throw new ToolError(`Your role in ${this.workspace.name} doesn’t allow that (${WorkspacePermission.label(permission)}). Ask an owner or admin.`);
        }
    }

    async client(): Promise<string> {
        if (this.token) return this.token.label();
        return this.via === 'api' ? 'API' : this.via === 'assistant' ? 'Ask AI' : 'MCP';
    }

    async machine(reference: unknown): Promise<Machine> {
        const ref = String(reference ?? '').trim();
        if (ref === '') throw new ToolError('Say which machine: its id or name. list_machines shows them.');

        if (/^\d+$/.test(ref)) {
            const machine = await this.workspace.machines().find(Number(ref));
            if (machine !== null) return machine;
        }

        const lower = ref.toLowerCase();
        const matches = await this.workspace.machines().whereRaw(sql`lower(name) = ${lower}`).get();
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
            throw new ToolError(`Several machines are called “${ref}”: ${matches.map((m) => `#${m.id}`).join(', ')}. Use the id.`);
        }

        const close = await this.workspace.machines().whereRaw(sql`lower(name) like ${'%' + lower + '%'}`).limit(5).pluck<string>('name');
        throw new ToolError(`No machine “${ref}” in ${this.workspace.name}.` + (close.length > 0 ? ` Did you mean: ${close.join(', ')}?` : ' list_machines shows them.'));
    }

    async service(machine: Machine, reference: unknown): Promise<Service> {
        const ref = String(reference ?? '').trim();
        if (ref === '') throw new ToolError('Say which service: its key, name or label. list_services shows them.');

        if (ref.startsWith('app:')) {
            const app = await AppReleases.find(machine, ref.slice(4));
            if (app !== null) return this.describeService(machine, app);
        }

        const services = await this.services(machine);
        const lower = ref.toLowerCase();
        const name = (s: Service) => String(s.name ?? '').replace(/^\/+/, '');
        const tests: ((s: Service) => boolean)[] = [
            (s) => (s.key ?? null) === ref,
            (s) => String(ServiceLabels.for(machine, s) ?? '').toLowerCase() === lower,
            (s) => name(s).toLowerCase() === lower,
            (s) => ServiceLabels.display(machine, s).toLowerCase() === lower,
            (s) => name(s).replace(/\.service$/, '').toLowerCase() === lower,
            (s) => friendlyName(String(s.name ?? '')).toLowerCase() === lower,
        ];
        for (const test of tests) {
            const found = services.filter(test);
            if (found.length === 1) return this.describeService(machine, found[0]);
            if (found.length > 1) {
                throw new ToolError(`Several services on ${machine.name} match “${ref}”: ${found.map((s) => s.key).join(', ')}. Use the key.`);
            }
        }

        const app = await AppReleases.find(machine, ref);
        if (app !== null) return this.describeService(machine, app);

        throw new ToolError(`No service “${ref}” on ${machine.name}. list_services shows what’s there.`);
    }

    async services(machine: Machine): Promise<Service[]> {
        return (await AppReleases.visible(machine)).filter((s) => typeof s.key === 'string');
    }

    async describeService(machine: Machine, service: Service): Promise<Service> {
        const release = AppReleases.parse((service.name as string | null | undefined) ?? null);
        const live = release === null ? {} : await AppReleases.live(machine);
        const details = (service.details ?? {}) as Record<string, unknown>;

        return {
            ...service,
            app: release !== null && release.app in live ? release.app : null,
            label: ServiceLabels.for(machine, service),
            found: ContainerNames.found(service),
            display: ServiceLabels.display(machine, service),
            icon: ServiceLabels.iconUrl(machine, service),
            managed: (details.managed ?? null) === 'true',
            container: String(service.key).startsWith('docker:'),
        };
    }

    async record(action: string, subject: string | null = null, machine: Machine | null = null, meta: Record<string, unknown> = {}): Promise<void> {
        await Activity.record(this.workspace, action, subject, machine, this.user, { ...meta, via: this.via, client: await this.client() });
    }

    async within<T>(work: () => T | Promise<T>): Promise<T> {
        const via = Object.fromEntries(
            Object.entries({ via: this.via, client: await this.client(), tool: this.tool, call: this.callId }).filter(([, value]) => value !== null),
        );
        // What it queues for machines is held to this connection's "Run commands" access (HostControl).
        return HostControl.within(this.allows(Scopes.COMMANDS), () => AuditContext.within(via, work));
    }

    async waitForJob(job: DaemonJob, seconds: number): Promise<DaemonJob> {
        const deadline = Date.now() + Math.max(0, Math.min(McpContext.MAX_WAIT_SECONDS, seconds)) * 1000;
        while (!McpContext.FINISHED.includes(job.state) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            await job.refresh();
        }
        return job;
    }

    url(path = '/'): string {
        return this.workspace.url(path);
    }
}
