/** App\Mcp\Tools\Workspace\DismissIssues (dismiss_issues): mark Needs attention items as read. */
import { boolval } from '@/server/laravel/php';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Issues } from './Issues';
import { Rules } from './Rules';

export class DismissIssues extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workspace\\DismissIssues';

    private readonly health = new WorkspaceHealth();
    private readonly issues = new Issues();

    name(): string {
        return 'dismiss_issues';
    }

    title(): string {
        return 'Mark Needs attention items as read';
    }

    description(): string {
        return (
            'Mark items in the workspace Home’s “Needs attention” list as read, like its “Mark as read” buttons. It hides them for everyone in the workspace, not just this person; it fixes nothing. An item comes back by itself if it happens again (it recovers and then fails again). ' +
            'Pass the ids from list_issues, or all: true for everything listed now (ids are then ignored). Ask the person before hiding items they haven’t seen. Returns how many were marked, the ids that weren’t in the list (already marked as read, cleared up, or not an issue id), and what’s left.'
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({
            ids: Schema.array(Schema.string('An item’s id, as list_issues returns it.', null, 300), 'The items to mark as read.', 200),
            all: Schema.boolean('Mark everything in the list now as read, instead of naming ids.'),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(
            Rules.given(args),
            {
                all: ['nullable', 'boolean'],
                ids: ['exclude_if:all,true', 'required', 'array', 'min:1', 'max:200'],
                'ids.*': ['string', 'max:300'],
            },
            { 'ids.required': 'Say which items: ids from list_issues, or all: true.' },
        );

        const shown = (await this.issues.current(context)).map((issue) => issue.id);
        const asked = boolval(data.all ?? false) ? shown : [...new Set((data.ids as unknown[]).map(String))];

        const marking = asked.filter((id) => shown.includes(id));
        const marked = marking.length === 0 ? 0 : await this.health.dismiss(context.workspace, marking);
        if (marked > 0) {
            await context.record('issues.dismiss', marked === 1 ? '1 item' : `${marked} items`);
        } else {
            AuditContext.nothingChanged();
        }

        const left = await this.issues.current(context);

        return {
            marked,
            notListed: asked.filter((id) => !shown.includes(id)),
            left: left.length,
            needsAttention: left.filter((issue) => issue.severity !== WorkspaceHealth.NOTICE).length,
            url: context.url('/'),
        };
    }
}
