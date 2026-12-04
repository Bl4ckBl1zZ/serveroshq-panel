/**
 * App\Support\Integrations\Chat\ThreadedChat: a chat target that keeps each post as a
 * ChatPost: the buttons carry the post's id, and the alert that says a problem is fixed
 * edits the post that opened it (falling back to a new message when the edit doesn't work).
 */
import { now } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import { ChatPost } from '@/server/models/ChatPost';
import { mbSubstr } from '../php';
import type { ChatAlert } from './ChatAlert';
import { ChatFailed } from './ChatFailed';
import type { ChatTarget } from './ChatTarget';

export interface ChatDestination {
    destination: string;
    integration: number | null;
}

export abstract class ThreadedChat implements ChatTarget {
    /** The name kept on each ChatPost, like "telegram". */
    abstract chat(): string;

    /** Where this alert goes for its workspace, and the integration it goes through. Empty when not set up or not wanted. */
    protected abstract destinations(alert: ChatAlert): Promise<ChatDestination[]>;

    /**
     * Posts the alert as post (saved already, so the buttons can carry its id) and
     * returns the chat's id for the message.
     *
     * @throws ChatFailed
     */
    protected abstract post(alert: ChatAlert, post: ChatPost): Promise<string>;

    /** Edits the open post to say it's fixed. False when it couldn't. */
    protected abstract resolve(recovery: ChatAlert, open: ChatPost): Promise<boolean>;

    async deliver(alert: ChatAlert): Promise<void> {
        for (const to of await this.destinations(alert)) {
            await this.deliverTo(alert, to.destination, to.integration);
        }
    }

    private async deliverTo(alert: ChatAlert, destination: string, integration: number | null): Promise<void> {
        const thread = alert.thread();
        const open = () =>
            ChatPost.query()
                .where('workspace_id', alert.workspace.id)
                .where('chat', this.chat())
                .where('destination', destination)
                .where('thread', thread)
                .where('state', ChatPost.OPEN);

        if (alert.resolves()) {
            let edited = false;
            for (const post of await open().whereNotNull('message_id').latest('id').limit(5).get()) {
                const done = await this.resolve(alert, post);
                await post.forceFill({ state: done ? ChatPost.RESOLVED : ChatPost.SENT, resolved_at: done ? now() : null }).save();
                edited = edited || done;
            }
            if (edited) return;
        }
        if (alert.editOnly) return;
        if (alert.opens()) {
            await open().update({ state: ChatPost.SENT });
        }

        const context = alert.context();
        const post = await ChatPost.query().create({
            workspace_id: alert.workspace.id,
            integration_id: integration,
            chat: this.chat(),
            destination,
            thread,
            event: mbSubstr(alert.event, 0, 60),
            subject: mbSubstr(alert.subject, 0, 200),
            state: alert.opens() ? ChatPost.OPEN : ChatPost.SENT,
            context: Object.keys(context).length === 0 ? null : context,
        });

        try {
            await post.forceFill({ message_id: mbSubstr(await this.post(alert, post), 0, 100) }).save();
        } catch (e) {
            if (!(e instanceof ChatFailed)) throw e;
            await post.forceFill({ state: ChatPost.FAILED, error: mbSubstr(e.message, 0, 300) }).save();
            const chat = this.chat();
            Log.warning(chat.charAt(0).toUpperCase() + chat.slice(1) + ' alert failed', { workspace: alert.workspace.id, event: alert.event, error: e.message });
        }
    }
}
