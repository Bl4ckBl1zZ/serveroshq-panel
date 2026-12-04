/** App\Mcp\Tools\Workspace\ListIssues (list_issues): what needs attention, worst first. */
import type { Machine } from '@/server/models/Machine';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Tool } from '../../Tool';
import { Issues } from './Issues';
import { Rules } from './Rules';

export class ListIssues extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workspace\\ListIssues';
    static readonly DEFAULT_LIMIT = 50;
    static readonly MAX_LIMIT = 200;

    private readonly issues = new Issues();

    name(): string {
        return 'list_issues';
    }

    title(): string {
        return 'List what needs attention';
    }

    description(): string {
        return (
            'What the workspace Home lists under “Needs attention”, worst first: machines that stopped reporting, never connected, or are low on disk or memory; services that stopped unexpectedly or keep restarting; monitors that are down or whose TLS certificate expires soon; and backups that failed, are overdue or aren’t set up for production machines. Items someone marked as read stay hidden until they happen again. ' +
            'Each item has its id (for dismiss_issues), severity (critical, warning, or notice: expected or less urgent, such as during maintenance or on a muted monitor), kind (machine.offline, machine.never_connected, machine.disk, machine.memory, machine.maintenance, service.down, service.crash_loop, service.needs_repair, monitor.down, monitor.certificate, backup.failed, backup.overdue or backup.off), title and plain-language detail as the dashboard says them, a short `fix` with the next step, when it started (`since`, ISO 8601, when known), the machine, service (key) and monitor (id) it’s about, and the dashboard link to fix it. ' +
            '`needsAttention` counts the critical and warning items, as the Home’s badge does, and `counts` gives each severity: both are for the whole workspace whatever the filters; `matching` is how many the filters let through. Use it to answer “is anything wrong?” and to decide what to look at first.'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({
            severity: Schema.string('Only items at least this serious: critical, warning (critical and warning), or notice (everything, the default).', Issues.SEVERITIES),
            machine: Schema.machine('Only items about this machine (its id or name), including its monitors.'),
            limit: Schema.integer('Most items to return (default 50).', 1, ListIssues.MAX_LIMIT),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(Rules.given(args), {
            severity: ['nullable', 'string', 'in:' + Issues.SEVERITIES.join(',')],
            machine: ['nullable', 'max:120', Rules.reference],
            limit: ['nullable', 'integer', 'min:1', `max:${ListIssues.MAX_LIMIT}`],
        });

        const machine: Machine | null = (data.machine ?? null) !== null ? await context.machine(data.machine) : null;
        const limit = Math.trunc(Number(data.limit ?? ListIssues.DEFAULT_LIMIT));

        const all = await this.issues.current(context);
        const counts: Record<string, number> = {};
        for (const issue of all) counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;

        let shown = all;
        if (data.severity !== undefined && data.severity !== null) {
            const worst = Issues.SEVERITIES.slice(0, Issues.SEVERITIES.indexOf(String(data.severity)) + 1);
            shown = shown.filter((issue) => worst.includes(issue.severity));
        }

        let presented: Record<string, unknown>[];
        let matching: number;
        if (machine !== null) {
            presented = (await this.issues.present(context, shown)).filter((issue) => ((issue.machine as { id?: number } | null)?.id ?? null) === machine.id);
            matching = presented.length;
            presented = presented.slice(0, limit);
        } else {
            matching = shown.length;
            presented = await this.issues.present(context, shown.slice(0, limit));
        }

        return {
            needsAttention: (counts[WorkspaceHealth.CRITICAL] ?? 0) + (counts[WorkspaceHealth.WARNING] ?? 0),
            counts: {
                critical: counts[WorkspaceHealth.CRITICAL] ?? 0,
                warning: counts[WorkspaceHealth.WARNING] ?? 0,
                notice: counts[WorkspaceHealth.NOTICE] ?? 0,
            },
            matching,
            issues: presented,
            truncated: matching > presented.length,
            url: context.url('/'),
        };
    }
}
