/**
 * App\Support\Integrations\Chat\ChatTargets (#[Singleton]): every chat alerts go to
 * besides email and the plain webhook. MonitorAlerts calls deliver() once per alert (and
 * once per finished deploy, as a ChatAlert.DEPLOY_NOTICE). Another chat registers its own
 * target with ChatTargets.make().register(...).
 */
import { app } from '@/server/laravel/container';
import { Log, report } from '@/server/log';
import type { ChatAlert } from './ChatAlert';
import type { ChatTarget } from './ChatTarget';

export class ChatTargets {
    static readonly KEY = 'App\\Support\\Integrations\\Chat\\ChatTargets';

    /** A target, or a loader that resolves it (PHP's class-string, made through the container). */
    private readonly targets = new Map<string, ChatTarget | (() => Promise<ChatTarget>)>([
        ['telegram', async () => (await import('../Telegram/TelegramChat')).TelegramChat.make()],
        ['discord', async () => (await import('../Discord/DiscordChat')).DiscordChat.make()],
        ['slack', async () => (await import('../Slack/SlackChat')).SlackChat.make()],
        ['teams', async () => (await import('../Teams/TeamsChat')).TeamsChat.make()],
    ]);

    static make(): ChatTargets {
        return app.make<ChatTargets>(ChatTargets.KEY, () => new ChatTargets());
    }

    register(key: string, target: ChatTarget | (() => Promise<ChatTarget>)): void {
        this.targets.set(key, target);
    }

    async deliver(alert: ChatAlert): Promise<void> {
        for (const [key, target] of this.targets) {
            try {
                await (typeof target === 'function' ? await target() : target).deliver(alert);
            } catch (e) {
                report(e);
                Log.warning('Chat alert failed', { workspace: alert.workspace.id, chat: key, event: alert.event });
            }
        }
    }
}
