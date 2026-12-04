/** App\Enums\Limit: a workspace's allowances. Ask the workspace (`workspace.limitOf(Limit.Machines)`), not the plan. */
import { backedEnum, type EnumValue } from './enum';

export const Limit = backedEnum('App\\Enums\\Limit', {
    Machines: 'machines',
    McpCalls: 'mcp_calls',
    LogRetentionDays: 'log_retention_days',
    LogLinesPerDay: 'log_lines_per_day',
    ActivityRetentionDays: 'activity_retention_days',
    Monitors: 'monitors',
    MinMonitorInterval: 'min_monitor_interval',
    StatusSubscribers: 'status_subscribers',
    ApiRequestsPerMinute: 'api_requests_per_minute',
    /** The most copies one app may run as. Null: as many as the panel allows (AppScaling::MAX). */
    AppCopies: 'app_copies',
});
export type Limit = EnumValue<typeof Limit>;
