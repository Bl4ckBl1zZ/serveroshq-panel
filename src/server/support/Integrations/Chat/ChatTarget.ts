/**
 * App\Support\Integrations\Chat\ChatTarget: a chat that alerts and deploy notices go to
 * (Telegram, Discord, Slack, Teams). ChatTargets hands every alert to every registered
 * target; each decides whether the workspace set it up and wants this alert, posts it,
 * and keeps whatever it needs to edit it when the alert that says it's fixed arrives.
 */
import type { ChatAlert } from './ChatAlert';

export interface ChatTarget {
    deliver(alert: ChatAlert): Promise<void>;
}
