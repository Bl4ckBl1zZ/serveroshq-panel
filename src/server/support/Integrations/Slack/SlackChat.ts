/**
 * App\Support\Integrations\Slack\SlackChat: alerts and deploy notices in the Slack
 * channels each connected Slack account picked: an alert goes to its alerts channel with
 * buttons, a finished deploy to its deploys channel with Roll back, and the alert that
 * says a monitor or machine is fixed redraws the message it opened.
 */
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import type { ChatPost } from '@/server/models/ChatPost';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { SlackMessage } from '@/server/models/SlackMessage';
import type { ChatAlert } from '../Chat/ChatAlert';
import { ChatFailed } from '../Chat/ChatFailed';
import { type ChatDestination, ThreadedChat } from '../Chat/ThreadedChat';
import { IntegrationFailed } from '../IntegrationFailed';
import { asRecord } from '../php';
import { CloudServers } from '../Servers/CloudServers';
import { SlackBlocks } from './SlackBlocks';
import { SlackClient } from './SlackClient';

/** SlackProvider::channel(), here so SlackChat needn't load the provider. */
export function slackChannel(integration: Integration, purpose: string): { id: string; name: string } | null {
    const value = integration.setting(purpose);
    if (value === null || typeof value !== 'object') return null;
    const record = asRecord(value);
    return typeof record.id === 'string' && record.id !== '' ? { id: record.id, name: String(record.name ?? record.id) } : null;
}

export class SlackChat extends ThreadedChat {
    static readonly KEY = 'App\\Support\\Integrations\\Slack\\SlackChat';

    static readonly CHAT = 'slack';

    static make(): SlackChat {
        return app.make<SlackChat>(SlackChat.KEY, () => new SlackChat());
    }

    chat(): string {
        return SlackChat.CHAT;
    }

    protected async destinations(alert: ChatAlert): Promise<ChatDestination[]> {
        const out: ChatDestination[] = [];
        const accounts = await Integration.query().where('workspace_id', alert.workspace.id).where('provider', 'slack').where('status', Integration.CONNECTED).orderBy('id').get();
        for (const integration of accounts) {
            const deploys = slackChannel(integration, 'deploys');
            // A deploy channel already says when a deploy failed and when the next one worked.
            if (!alert.isDeployNotice() && alert.isDeploy() && deploys !== null) continue;
            const channel = alert.isDeployNotice() ? deploys : slackChannel(integration, 'alerts');
            if (channel !== null) out.push({ destination: channel.id, integration: integration.id });
        }
        return out;
    }

    protected async post(alert: ChatAlert, post: ChatPost): Promise<string> {
        const integration = post.integration_id === null ? null : await Integration.query().find(post.integration_id);
        if (integration === null) throw new ChatFailed('The Slack account is gone.');
        const deploy = alert.isDeployNotice();
        const message = new SlackMessage({
            chat_post_id: post.id,
            integration_id: integration.id,
            channel: post.destination,
            ts: '',
            kind: deploy ? SlackMessage.DEPLOY : SlackMessage.ALERT,
            payload: deploy ? await SlackBlocks.deployPayload(alert) : SlackBlocks.alertPayload(alert),
        });
        message.setRelation('post', post);

        let sent: Record<string, unknown>;
        try {
            sent = await SlackChat.client(integration).call('chat.postMessage', {
                channel: post.destination,
                ...SlackBlocks.draw(message),
                unfurl_links: false,
                unfurl_media: false,
            });
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            await SlackChat.failed(integration, e);
            throw new ChatFailed(e.message);
        }
        message.ts = String(sent.ts ?? '');
        await message.save();

        return message.ts;
    }

    protected async resolve(recovery: ChatAlert, open: ChatPost): Promise<boolean> {
        const message = await SlackMessage.query().where('chat_post_id', open.id).with('integration').first();
        if (!(message instanceof SlackMessage) || message.ts === '') return false;
        message.payload = { ...message.payload, resolved: { subject: recovery.subject, lines: recovery.lines, at: now().toIso8601String() } };

        if (!(await this.redraw(message))) return false;
        await message.save();

        return true;
    }

    /** Draws the message again as it is now. False when Slack wouldn't take it. */
    async redraw(message: SlackMessage): Promise<boolean> {
        const integration = await message.related<Integration>('integration');
        try {
            await SlackChat.client(integration).call('chat.update', { channel: message.channel, ts: message.ts, ...SlackBlocks.draw(message) });
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            await SlackChat.failed(integration, e);
            Log.warning('Slack message update failed', { integration: message.integration_id, error: e.message });
            return false;
        }

        return true;
    }

    /** A job someone started from a message finished: the message says how it went. */
    async jobFinished(job: DaemonJob): Promise<void> {
        const messages = await SlackMessage.query().where('job_id', job.id).with('integration').get();
        for (const message of messages) {
            const ok = job.state === 'succeeded';
            const error = job.error !== null && typeof job.error === 'object' ? String(asRecord(job.error).message ?? '').trim() : '';
            let what: string;
            if (job.kind === 'rollback') {
                what = ok ? 'Rolled back to ' + String(asRecord(asRecord(job.command).job).release ?? '').slice(0, 7) + '.' : 'The roll back didn’t work' + (error !== '' ? `: ${error}` : '.');
            } else if (job.kind === 'deploy') {
                what = ok ? 'Deployed it again.' : 'The deploy didn’t work' + (error !== '' ? `: ${error}` : '.');
            } else {
                what = ok ? 'Restarted ' + (job.service ?? 'it') + '.' : 'The restart didn’t work' + (error !== '' ? `: ${error}` : '.');
            }
            message.note(what);
            if (ok && ['rollback', 'deploy'].includes(job.kind)) {
                message.payload = { ...message.payload, rolledBack: true };
            }
            message.job_id = null;
            await message.save();
            await this.redraw(message);
        }
    }

    static client(integration: Integration): SlackClient {
        return new SlackClient(integration.credential('bot_token'));
    }

    private static async failed(integration: Integration, e: IntegrationFailed): Promise<void> {
        if (e.refusedCredentials() || e.reason === IntegrationFailed.PERMISSION) {
            await CloudServers.failed(integration, e);
        }
    }
}
