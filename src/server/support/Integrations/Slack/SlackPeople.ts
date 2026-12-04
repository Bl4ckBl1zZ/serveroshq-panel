/**
 * App\Support\Integrations\Slack\SlackPeople: who a Slack user is in the workspace. Once
 * linked, a Slack user acts as that member. A Slack account whose email is a member's
 * verified email is linked the first time it presses or types something (when the app can
 * read emails); anyone else gets a one-time link to sign in and link it.
 */
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import type { Integration } from '@/server/models/Integration';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { ChatLinks } from '../Chat/ChatLinks';
import { IntegrationFailed } from '../IntegrationFailed';
import { asRecord, isInt, mbSubstr } from '../php';
import { SlackChat } from './SlackChat';

export interface SlackLinkHeld {
    integration: number;
    user: string;
    name: string | null;
}

/** SlackProvider::emailLinking(), here so SlackPeople needn't load the provider. */
export function slackEmailLinking(integration: Integration): boolean {
    return String(integration.meta?.scopes ?? '').split(',').includes('users:read.email');
}

function held(value: unknown): SlackLinkHeld | null {
    const h = value !== null && typeof value === 'object' ? asRecord(value) : null;
    return h !== null && isInt(h.integration) && typeof h.user === 'string' ? { integration: h.integration, user: h.user, name: typeof h.name === 'string' ? h.name : null } : null;
}

export class SlackPeople {
    static readonly LINK_MINUTES = 30;

    static async member(integration: Integration, slackUser: string, name: string | null = null): Promise<User | null> {
        const workspace = await integration.related<Workspace>('workspace');
        const linked = await ChatLinks.member(workspace, SlackChat.CHAT, slackUser);
        if (linked !== null || !slackEmailLinking(integration)) return linked;

        let user: Record<string, unknown>;
        try {
            user = asRecord((await SlackChat.client(integration).read('users.info', { user: slackUser })).user ?? {});
        } catch (e) {
            if (e instanceof IntegrationFailed) return null;
            throw e;
        }
        const email = String(asRecord(user.profile).email ?? '').trim().toLowerCase();
        if (email === '' || user.deleted === true || user.is_bot === true || (user.team_id ?? null) !== (integration.meta?.team_id ?? null)) return null;
        const member = await workspace.members().whereRaw(sql`lower(users.email) = ${email}`).whereNotNull('users.email_verified_at').first();
        if (!(member instanceof User)) return null;
        await SlackPeople.link(integration, member, slackUser, name ?? (typeof user.name === 'string' ? user.name : null), 'email');

        return member;
    }

    static async link(integration: Integration, user: User, slackUser: string, name: string | null, how: string): Promise<void> {
        const workspace = await integration.related<Workspace>('workspace');
        await ChatIdentity.query()
            .where('workspace_id', workspace.id)
            .where('chat', SlackChat.CHAT)
            .where((q) => q.where('user_id', user.id).orWhere('external_id', slackUser))
            .delete();
        await ChatIdentity.query().create({
            workspace_id: workspace.id,
            user_id: user.id,
            chat: SlackChat.CHAT,
            external_id: slackUser,
            external_name: name === null ? null : mbSubstr(name, 0, 120),
        });
        await AuditContext.within({ via: SlackChat.CHAT }, () =>
            Activity.record(workspace, 'alerts.chat_link', name ?? slackUser, null, user, { channel: SlackChat.CHAT, by: how, account: integration.label }),
        );
    }

    /** A page that links the Slack user to whoever opens it while signed in. Works once, for half an hour. */
    static async linkUrl(integration: Integration, slackUser: string, name: string | null): Promise<string> {
        const token = Str.random(40);
        await Cache.put(SlackPeople.key(token), { integration: integration.id, user: slackUser, name }, now().addMinutes(SlackPeople.LINK_MINUTES));
        const workspace = await integration.related<Workspace>('workspace');

        return workspace.url('/integrations/' + integration.id + '/slack/link/' + token);
    }

    static async pending(token: string): Promise<SlackLinkHeld | null> {
        return /^[A-Za-z0-9]{40}$/.test(token) ? held(await Cache.get(SlackPeople.key(token))) : null;
    }

    /** The link, used up. */
    static async redeem(token: string): Promise<SlackLinkHeld | null> {
        if ((await SlackPeople.pending(token)) === null) return null;
        return held(await Cache.pull(SlackPeople.key(token)));
    }

    private static key(token: string): string {
        return 'slack-link:' + createHash('sha256').update(token).digest('hex');
    }
}
