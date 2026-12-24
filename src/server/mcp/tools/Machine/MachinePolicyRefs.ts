/**
 * App\Mcp\Tools\Machine\MachinePolicyRefs (app/Mcp/Tools/Machine/MachinePolicyRefs.php): a
 * machine policy by id, name or "default", and how the tools show one.
 */
import { sql } from 'kysely';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import type { Workspace } from '@/server/models/Workspace';
import { MachinePolicies, type PolicyRule } from '@/server/support/Machines/MachinePolicies';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';

export const MachinePolicyRefs = {
    phpClass: 'App\\Mcp\\Tools\\Machine\\MachinePolicyRefs',

    async find(context: McpContext, given: unknown): Promise<MachinePolicy> {
        const reference = String(given ?? '').trim();
        if (reference === '') {
            throw new ToolError('Say which policy: its id or name. list_machine_policies shows them.');
        }
        if (reference.toLowerCase() === 'default') {
            return MachinePolicies.defaultFor(context.workspace);
        }

        if (/^\d+$/.test(reference)) {
            const policy = await context.workspace.machinePolicies().find(Number(reference));
            if (policy !== null) return policy;
        }

        const matches = await context.workspace
            .machinePolicies()
            .whereRaw(sql`lower(name) = ${reference.toLowerCase()}`)
            .get();
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
            throw new ToolError(`Several policies are called “${reference}”: ${matches.map((p) => `#${p.id}`).join(', ')}. Use the id.`);
        }

        throw new ToolError(`No machine policy “${reference}” in ${context.workspace.name}. list_machine_policies shows them.`);
    },

    async present(policy: MachinePolicy, machines: number | null = null): Promise<Record<string, unknown>> {
        let appliesTo: (PolicyRule | null)[] | null = null;
        if (policy.applies_to !== null && policy.applies_to !== undefined) {
            const workspace = (await policy.related<Workspace>('workspace'))!;
            appliesTo = [];
            for (const rule of policy.applies_to as PolicyRule[]) appliesTo.push(await MachinePolicies.describeRule(workspace, rule));
        }
        const all: Record<string, unknown> = {
            id: policy.id,
            name: policy.name,
            default: policy.is_default,
            discovery: policy.discovery,
            logs: policy.logs,
            logIpMasking: policy.log_ip_masking,
            securityWatch: policy.security_watch,
            errorReports: policy.error_reports,
            statusPageNewServices: policy.status_page_new,
            dockerCleanup: policy.docker_cleanup,
            updates: policy.updates,
            pinnedVersion: policy.updates === 'pinned' ? policy.pinned_version : null,
            appliesTo,
            position: policy.is_default ? null : policy.position,
            machines,
        };

        return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== null && value !== undefined));
    },
};
