/** App\Mcp\Tools\Team\UpdateMyNotifications (update_my_notifications): change what you're emailed. */
import { Rule } from '@/server/laravel/validation';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Team } from './Team';

export class UpdateMyNotifications extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\UpdateMyNotifications';

    static override notAudited = 'Personal: what you’re emailed; changes nothing for the team';

    name(): string {
        return 'update_my_notifications';
    }

    title(): string {
        return 'Change my email preferences';
    }

    description(): string {
        return (
            'Changes what you (the person this connection acts as) are emailed from this workspace, as Settings › Profile does. `alert_emails`: all (every alert, and again when it’s fixed), problems (only when something breaks) or none; alerts only go to owners and admins, so for other roles this is kept but has no effect. `weekly_summary`: true or false for the Monday summary email. ' +
            'Give one or both; what you leave out stays as it is. Only affects you, never anyone else. Returns your preferences as get_my_notifications does.'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({
            alert_emails: Schema.string('Which alert emails you get: all, problems or none.', Object.keys(Team.ALERT_EMAILS)),
            weekly_summary: Schema.boolean('Whether you get the weekly summary email.'),
        });
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): null {
        return null;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(
            args,
            {
                alert_emails: ['sometimes', 'required', Rule.in(Object.keys(Team.ALERT_EMAILS))],
                weekly_summary: ['sometimes', 'required', 'boolean'],
            },
            { 'alert_emails.in': 'alert_emails must be all, problems or none.' },
        );
        if (Object.keys(data).length === 0) {
            throw new ToolError('Say what to change: alert_emails (all, problems or none), weekly_summary (true or false), or both.');
        }

        const changes: Record<string, unknown> = {};
        if ('alert_emails' in data) changes.alert_emails = data.alert_emails;
        if ('weekly_summary' in data) changes.weekly_summary = boolish(data.weekly_summary);
        await context.workspace.members().updateExistingPivot(context.user.id, changes);

        return { ...(await Team.notifications(context)), note: 'Saved.' };
    }
}

/** PHP's (bool) on a value the boolean rule let through. */
function boolish(value: unknown): boolean {
    return !(value === false || value === 0 || value === '0' || value === '' || value === null || value === undefined);
}
