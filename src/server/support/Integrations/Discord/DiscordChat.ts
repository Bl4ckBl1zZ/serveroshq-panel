/**
 * App\Support\Integrations\Discord\DiscordChat: alerts in the Discord channel the
 * workspace picked, as an embed with buttons (Check now, Restart, Mute 1 hour, Open), and
 * every finished deploy in its deploys channel. The alert that says it's fixed edits the
 * message.
 */
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import { ChatPost } from '@/server/models/ChatPost';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import { type ChatAction, ChatAction as Actions } from '../Chat/ChatAction';
import type { ChatAlert } from '../Chat/ChatAlert';
import { ChatFailed } from '../Chat/ChatFailed';
import { type ChatDestination, ThreadedChat } from '../Chat/ThreadedChat';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr, truthy } from '../php';
import { DiscordApp } from './DiscordApp';
import { DiscordClient } from './DiscordClient';

export class DiscordChat extends ThreadedChat {
    static readonly KEY = 'App\\Support\\Integrations\\Discord\\DiscordChat';

    static readonly RED = 0xe5484d;
    static readonly GREEN = 0x30a46c;

    static make(): DiscordChat {
        return app.make<DiscordChat>(DiscordChat.KEY, () => new DiscordChat());
    }

    chat(): string {
        return 'discord';
    }

    static async account(workspaceId: number): Promise<Integration | null> {
        if (!DiscordApp.configured()) return null;
        return Integration.query().where('workspace_id', workspaceId).where('provider', 'discord').where('status', Integration.CONNECTED).first();
    }

    protected async destinations(alert: ChatAlert): Promise<ChatDestination[]> {
        const integration = await DiscordChat.account(alert.workspace.id);
        if (integration === null) return [];
        const alerts = integration.setting('alerts');
        const deploys = integration.setting('deploys');
        let channel: unknown;
        if (alert.isDeployNotice()) channel = deploys;
        // With a deploys channel, its notices say how each deploy went; the alert would only repeat it.
        else if (alert.isDeploy() && typeof deploys === 'string') channel = null;
        else channel = alerts;

        return typeof channel === 'string' && channel !== '' ? [{ destination: channel, integration: integration.id }] : [];
    }

    protected async post(alert: ChatAlert, post: ChatPost): Promise<string> {
        let sent: Record<string, unknown>;
        try {
            sent = await new DiscordClient().postMessage(post.destination, DiscordChat.message(alert, post, alert.actions()));
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            throw new ChatFailed(e.message);
        }

        return String(sent.id ?? '');
    }

    protected async resolve(recovery: ChatAlert, open: ChatPost): Promise<boolean> {
        try {
            await new DiscordClient().editMessage(open.destination, String(open.message_id ?? ''), DiscordChat.message(recovery, open, [], `Earlier: ${open.subject}.`));
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            return false;
        }
        return true;
    }

    static message(alert: ChatAlert, post: ChatPost, actions: ChatAction[], footer: string | null = null): Record<string, unknown> {
        const link = /^https?:\/\//i.test(alert.url);
        const buttons: Record<string, unknown>[] = actions.map((action) => ({
            type: 2,
            style: action === Actions.CheckNow ? 1 : 2,
            label: mbSubstr(alert.label(action), 0, 80),
            custom_id: `serveros:${action}:${post.id}`,
        }));
        if (link) buttons.push({ type: 2, style: 5, label: mbSubstr(alert.actionLabel, 0, 80), url: alert.url });

        const description = [...alert.lines.map((line) => DiscordChat.escape(line)), footer === null ? null : DiscordChat.escape(footer)].filter((v): v is string => truthy(v)).join('\n');
        const embed: Record<string, unknown> = {
            title: mbSubstr(DiscordChat.escape(alert.subject), 0, 256),
            description: description === '' ? null : mbSubstr(description, 0, 4000),
            url: link ? alert.url : null,
            color: alert.bad ? DiscordChat.RED : DiscordChat.GREEN,
            timestamp: now().toIso8601String(),
        };

        return {
            embeds: [Object.fromEntries(Object.entries(embed).filter(([, v]) => v !== null))],
            components: buttons.length === 0 ? [] : [{ type: 1, components: buttons.slice(0, 5) }],
            allowed_mentions: { parse: [] },
        };
    }

    static escape(text: string): string {
        return text.replace(/([\\*_~`|>[\]])/g, '\\$1').replace(/^(\s*)([#-])/gm, '$1\\$2');
    }

    /** What the account page shows: the server's channels to pick from, what's picked, who linked their account, and the last alerts posted. */
    static async accountProps(integration: Integration): Promise<Record<string, unknown>> {
        let error: string | null = null;
        let channels: { id: string; name: string }[] = [];
        try {
            channels = await new DiscordClient().channels(integration.credential('guild_id'));
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            error = e.message;
        }
        const identities = await ChatIdentity.query().where('workspace_id', integration.workspace_id).where('chat', 'discord').scope('ofMembers').with('user').orderBy('created_at').get();
        const members: Record<string, unknown>[] = [];
        for (const identity of identities) {
            const user = await identity.related<User>('user');
            members.push({ id: identity.id, name: user.name, discord: identity.external_name, linkedAt: identity.created_at?.toIso8601String() ?? null });
        }
        const posts = await ChatPost.query().where('integration_id', integration.id).latest('id').limit(8).get();

        return {
            kind: 'discord',
            channels,
            error,
            alerts: integration.setting('alerts'),
            deploys: integration.setting('deploys'),
            commands: (Math.trunc(Number(integration.meta?.commands ?? 0)) || 0) > 0,
            members,
            posts: posts.map((post) => ({
                id: post.id,
                subject: post.subject,
                state: post.state,
                error: post.error,
                at: post.created_at?.toIso8601String() ?? null,
                resolvedAt: post.resolved_at?.toIso8601String() ?? null,
            })),
        };
    }
}
