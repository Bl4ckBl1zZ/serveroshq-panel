/**
 * App\Support\Integrations\Chat\ChatLinks: one-time codes that tie a chat account (a
 * Telegram or Discord user) to the workspace member who asked for the code in the
 * panel. A code works once, for ten minutes, and only in the workspace it was made for.
 *
 *   const { code } = await ChatLinks.make(workspace, user, 'telegram');
 *   await ChatLinks.redeem('telegram', workspace, code, '4242', '@sam');
 */
import { createHash, randomInt } from 'node:crypto';
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { Activity } from '@/server/models/Activity';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { asRecord, mbSubstr } from '../php';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LENGTH = 8;

export class ChatLinks {
    static readonly MINUTES = 10;

    static readonly CHANNELS = ['telegram', 'discord'] as const;

    static async make(workspace: Workspace, user: User, channel: string): Promise<{ code: string; expiresAt: Carbon }> {
        const mine = ChatLinks.userKey(workspace, user, channel);
        const previous = await Cache.get(mine);
        if (typeof previous === 'string') {
            await Cache.forget(ChatLinks.codeKey(channel, previous));
        }

        let code: string;
        do {
            code = '';
            for (let i = 0; i < LENGTH; i++) code += ALPHABET[randomInt(0, ALPHABET.length)];
        } while (!(await Cache.add(ChatLinks.codeKey(channel, code), { workspace: workspace.id, user: user.id }, now().addMinutes(ChatLinks.MINUTES))));
        await Cache.lock(ChatLinks.claimKey(channel, code), ChatLinks.MINUTES * 60).forceRelease();
        await Cache.put(mine, code, now().addMinutes(ChatLinks.MINUTES));

        return { code, expiresAt: Carbon.now().addMinutes(ChatLinks.MINUTES) };
    }

    /**
     * Links the chat account to whoever made the code, when the code is right and for
     * this workspace. Turns away a chat account that keeps guessing.
     */
    static async redeem(channel: string, workspace: Workspace, code: string, externalId: string, externalName: string | null): Promise<User | null> {
        const limiter = `chat-link:${channel}:${externalId}`;
        if (await RateLimiter.tooManyAttempts(limiter, 10)) return null;
        await RateLimiter.hit(limiter, 600);

        code = code.trim().toUpperCase();
        if (!new RegExp(`^[${ALPHABET}]{${LENGTH}}$`).test(code)) return null;
        const held = await Cache.get(ChatLinks.codeKey(channel, code));
        if (held === null || typeof held !== 'object' || asRecord(held).workspace !== workspace.id) return null;
        // Claimed in one step, so two chat accounts redeeming at once can't both get it.
        if (!(await Cache.lock(ChatLinks.claimKey(channel, code), ChatLinks.MINUTES * 60).get())) return null;
        await Cache.forget(ChatLinks.codeKey(channel, code));

        const userId = asRecord(held).user ?? null;
        const user = userId === null ? null : await User.query().find(userId);
        if (!(user instanceof User) || !(await workspace.hasMember(user))) return null;
        await Cache.forget(ChatLinks.userKey(workspace, user, channel));

        await ChatIdentity.query()
            .where('workspace_id', workspace.id)
            .where('chat', channel)
            .where((q) => q.where('user_id', user.id).orWhere('external_id', externalId))
            .delete();
        await ChatIdentity.query().create({
            workspace_id: workspace.id,
            user_id: user.id,
            chat: channel,
            external_id: externalId,
            external_name: externalName === null ? null : mbSubstr(externalName, 0, 120),
        });
        await RateLimiter.clear(limiter);
        await Activity.record(workspace, 'alerts.chat_link', externalName, null, user, { channel });

        return user;
    }

    /** The member a chat account is linked to, while they're still in the workspace. */
    static async member(workspace: Workspace, channel: string, externalId: string): Promise<User | null> {
        const identity = await ChatIdentity.query().where('workspace_id', workspace.id).where('chat', channel).where('external_id', externalId).with('user').first();
        const user = identity === null ? null : await identity.related<User | null>('user');

        return user instanceof User && (await workspace.hasMember(user)) ? user : null;
    }

    static async of(workspace: Workspace, user: User, channel: string): Promise<ChatIdentity | null> {
        return ChatIdentity.query().where('workspace_id', workspace.id).where('chat', channel).where('user_id', user.id).first();
    }

    private static codeKey(channel: string, code: string): string {
        return 'chat-link-code:' + channel + ':' + createHash('sha256').update(code).digest('hex');
    }

    private static claimKey(channel: string, code: string): string {
        return ChatLinks.codeKey(channel, code) + ':claimed';
    }

    private static userKey(workspace: Workspace, user: User, channel: string): string {
        return `chat-link-user:${workspace.id}:${user.id}:${channel}`;
    }
}
