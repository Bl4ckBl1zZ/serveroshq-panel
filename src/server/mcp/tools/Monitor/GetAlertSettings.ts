/** App\Mcp\Tools\Monitor\GetAlertSettings (get_alert_settings). */
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';
import { AlertSettings } from './AlertSettings';

export class GetAlertSettings extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\GetAlertSettings';

    name(): string {
        return 'get_alert_settings';
    }

    title(): string {
        return 'Get alert settings';
    }

    description(): string {
        return (
            'Returns where the workspace’s alerts go: email (on or off; it goes to owners and admins, each getting all alerts, only problems, or none as they chose; recipients lists them to people who may change the settings) whether a webhook (a Slack or Discord incoming webhook, or any https endpoint) is set, and whether a Telegram chat is set (its bot posts there). The webhook’s address is never returned, only its host, and the Telegram bot’s token never is, only its chat id (to people who may change them). ' +
            'Also what sends an alert, and how many monitors have their alerts off or muted. Change it with update_alert_settings; send_test_alert tries a webhook or the Telegram chat.'
        );
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        return AlertSettings.present(context);
    }
}
