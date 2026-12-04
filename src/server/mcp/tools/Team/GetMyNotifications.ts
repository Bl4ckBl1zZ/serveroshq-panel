/** App\Mcp\Tools\Team\GetMyNotifications (get_my_notifications): what you're emailed from this workspace. */
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';
import { Team } from './Team';

export class GetMyNotifications extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\GetMyNotifications';

    name(): string {
        return 'get_my_notifications';
    }

    title(): string {
        return 'Get my email preferences';
    }

    description(): string {
        return (
            'Returns what you (the person this connection acts as) are emailed from this workspace, as Settings › Profile shows it: `alertEmails` (all: every alert and the “it’s back” emails; problems: only when something breaks; none) and `weeklySummary` (the Monday summary, on or off). ' +
            '`getsAlerts` says whether your role is sent alerts at all (only owners and admins are), and `workspaceSendsAlertEmails` whether alert emails are on for the workspace. These are only yours; everyone chooses their own. update_my_notifications changes them.'
        );
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        return Team.notifications(context);
    }
}
