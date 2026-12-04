/**
 * App\Http\Controllers\ChatAccountController (app/Http/Controllers/ChatAccountController.php):
 * a member's chat accounts (Telegram, Discord, Slack): a one-time code to link one, and
 * unlinking it.
 *
 *   code     POST    {workspace}/settings/chat-accounts/{chat}  workspace.settings.chat-accounts.code
 *   destroy  DELETE  {workspace}/settings/chat-accounts/{chat}  workspace.settings.chat-accounts.destroy
 *
 * chatAccountProps() is PHP's static props(), for the profile page.
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit, NotAudited } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { ChatLinks } from '@/server/support/Integrations/Chat/ChatLinks';
import { DiscordChat } from '@/server/support/Integrations/Discord/DiscordChat';
import { TelegramWebhooks } from '@/server/support/Integrations/Telegram/TelegramWebhooks';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    code: NotAudited('Makes a one-time code; linking is recorded when the code is used'),
    destroy: Audited,
};

/** Chats whose accounts are listed and can be unlinked here. Slack people link by email or Slack's own link page, so there's no code for it. */
export const CHATS: Record<string, string> = { telegram: 'Telegram', discord: 'Discord', slack: 'Slack' };

/** Where the chat answers for this workspace (the bot's @name, the Discord server), or null when it doesn't. */
async function where(workspace: Workspace, chat: string): Promise<string | null> {
    if (chat === 'telegram') {
        const bot = await TelegramWebhooks.answering(workspace);
        return bot === null ? null : String(bot.username ?? '');
    }
    if (chat === 'discord') {
        const account = await DiscordChat.account(workspace.id);
        return account === null ? null : account.label;
    }
    return null;
}

export const code: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const chat = String(req.routeParameter<string>('chat'));
    await Gate.authorize('view', workspace);
    const at = await where(workspace, chat);
    abortIf(at === null, 404);

    const made = await ChatLinks.make(workspace, req.user<User>()!, chat);

    return json(
        {
            code: made.code,
            expiresAt: made.expiresAt.toIso8601String(),
            command: '/link ' + made.code,
            link: chat === 'telegram' && at !== '' ? 'https://t.me/' + at + '?start=' + made.code : null,
        },
        200,
        { 'Cache-Control': 'no-store, private' },
    );
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const chat = String(req.routeParameter<string>('chat'));
    await Gate.authorize('view', workspace);
    abortUnless(chat in CHATS, 404);
    const user = req.user<User>()!;

    const identity = await ChatLinks.of(workspace, user, chat);
    if (identity === null) {
        AuditContext.nothingChanged();
        return back();
    }
    await identity.delete();
    await Activity.record(workspace, 'alerts.chat_unlink', identity.external_name, null, user, { channel: chat });
    Inertia.flash('toast', { type: 'success', message: __('Unlinked your :chat account.', { chat: CHATS[chat] }) });

    return back();
};

/** The member's chat accounts for their profile: the chats this workspace answers in, and the ones they linked. */
export async function chatAccountProps(workspace: Workspace, user: User): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (const [chat, name] of Object.entries(CHATS)) {
        const at = await where(workspace, chat);
        const identity = await ChatLinks.of(workspace, user, chat);
        if (at === null && identity === null) continue;
        out.push({
            chat,
            name,
            ready: at !== null,
            where: at === null || at === '' ? null : chat === 'telegram' ? '@' + at : at,
            linked: identity === null ? null : { name: identity.external_name, at: identity.created_at?.toIso8601String() ?? null },
        });
    }
    return out;
}
