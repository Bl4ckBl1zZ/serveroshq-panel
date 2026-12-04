/**
 * App\Support\Integrations\Teams\TeamsChat: cards in the Teams channels the workspace
 * connected. A workflow webhook gives no message id, so a card can't be changed: resolve()
 * says so, and the alert that says it's fixed is posted as a card of its own.
 */
import { app } from '@/server/laravel/container';
import type { ChatPost } from '@/server/models/ChatPost';
import { Integration } from '@/server/models/Integration';
import type { ChatAlert } from '../Chat/ChatAlert';
import { ChatFailed } from '../Chat/ChatFailed';
import { type ChatDestination, ThreadedChat } from '../Chat/ThreadedChat';
import { IntegrationFailed } from '../IntegrationFailed';
import { truthy } from '../php';
import { CloudServers } from '../Servers/CloudServers';
import { TeamsCards } from './TeamsCards';
import { TeamsClient } from './TeamsClient';

/** TeamsProvider::wants(), here so TeamsChat needn't load the provider. */
export function teamsWants(integration: Integration, purpose: string): boolean {
    return truthy(integration.setting(purpose, true));
}

export class TeamsChat extends ThreadedChat {
    static readonly KEY = 'App\\Support\\Integrations\\Teams\\TeamsChat';

    static readonly CHAT = 'teams';

    static make(): TeamsChat {
        return app.make<TeamsChat>(TeamsChat.KEY, () => new TeamsChat());
    }

    chat(): string {
        return TeamsChat.CHAT;
    }

    protected async destinations(alert: ChatAlert): Promise<ChatDestination[]> {
        const out: ChatDestination[] = [];
        const accounts = await Integration.query().where('workspace_id', alert.workspace.id).where('provider', 'teams').where('status', Integration.CONNECTED).orderBy('id').get();
        for (const integration of accounts) {
            const deploys = teamsWants(integration, 'deploys');
            const wanted = alert.isDeployNotice() ? deploys : alert.isDeploy() ? !deploys && teamsWants(integration, 'alerts') : teamsWants(integration, 'alerts');
            if (wanted) out.push({ destination: String(integration.id), integration: integration.id });
        }
        return out;
    }

    protected async post(alert: ChatAlert, post: ChatPost): Promise<string> {
        const integration = post.integration_id === null ? null : await Integration.query().find(post.integration_id);
        if (integration === null) throw new ChatFailed('The Teams channel is gone.');
        try {
            await new TeamsClient(integration.credential('webhook_url')).postCard(await TeamsCards.alert(alert));
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            if (e.refusedCredentials() || e.reason === IntegrationFailed.PERMISSION) await CloudServers.failed(integration, e);
            throw new ChatFailed(e.message);
        }

        return '';
    }

    protected async resolve(_recovery: ChatAlert, _open: ChatPost): Promise<boolean> {
        return false;
    }
}
