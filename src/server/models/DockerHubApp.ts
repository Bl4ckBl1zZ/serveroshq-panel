/**
 * App\Models\DockerHubApp (app/Models/DockerHubApp.php), table `docker_hub_apps`.
 *
 * An app deployed from a Docker Hub repository's tag, and whether a push of
 * a new image to that tag redeploys it. Docker Hub's webhooks carry no
 * signature, so each app's webhook address has its own secret in it: only
 * its hash is looked up, and the address is kept encrypted to show again.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Machine } from './Machine';
import crypto from 'node:crypto';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';

export interface DockerHubAppAttributes {
    id: number;
    machine_id: number;
    /** the app's name */
    service: string;
    /** the Docker Hub account, null once it's disconnected */
    integration_id: number | null;
    /** namespace/name, like acme/web */
    repository: string;
    tag: string;
    /** the image ServerOS last deployed */
    digest: string | null;
    redeploy_on_push: boolean;
    /** who turned it on, whom push deploys run as */
    push_user_id: number | null;
    /** sha256 of the address's secret */
    hook_key: string | null;
    hook_token: string | null;
    first_delivery_at: Carbon | null;
    last_delivery_at: Carbon | null;
    /** a push of the watched tag */
    last_push_at: Carbon | null;
    last_push_digest: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface DockerHubApp extends DockerHubAppAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class DockerHubApp extends Model {
    static override table = 'docker_hub_apps';
    static override phpClass = 'App\\Models\\DockerHubApp';
    static override guarded = ['id'];
    static override hidden = ['hook_key', 'hook_token'];
    static override casts = {
        redeploy_on_push: 'boolean',
        hook_token: 'encrypted',
        first_delivery_at: 'datetime',
        last_delivery_at: 'datetime',
        last_push_at: 'datetime',
    } as const;

    static readonly TOKEN_PATTERN = '[A-Za-z0-9]{40}';

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    static keyOf(token: string): string {
        return crypto.createHash('sha256').update(token).digest('hex');
    }

    static async forToken(token: string): Promise<DockerHubApp | null> {
        return DockerHubApp.query().where('hook_key', DockerHubApp.keyOf(token)).with('machine.workspace', 'integration').first();
    }

    /** A new secret for the webhook address: the old address stops working. */
    newHook(): string {
        const token = Str.random(40);
        this.forceFill({ hook_key: DockerHubApp.keyOf(token), hook_token: token, first_delivery_at: null, last_delivery_at: null });
        return token;
    }

    hookUrl(): string | null {
        return this.hook_token === null ? null : String(config('app.url') ?? '').replace(/\/+$/, '') + '/api/docker-hub/webhook/' + this.hook_token;
    }
}
