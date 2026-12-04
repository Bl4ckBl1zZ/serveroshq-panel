/**
 * App\Models\ContainerRegistry (app/Models/ContainerRegistry.php), table `container_registries`.
 *
 * A workspace's login for a container registry, for deploys that pull
 * private images from it. The password goes to a machine only with a
 * deploy, is never stored in the job, and is never shown again.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Workspace } from './Workspace';

export interface ContainerRegistryAttributes {
    id: number;
    workspace_id: number;
    host: string;
    username: string;
    password: string;
    user_id: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    /** the Docker Hub account it came from, when it did */
    integration_id: number | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ContainerRegistry extends ContainerRegistryAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ContainerRegistry extends Model {
    static override table = 'container_registries';
    static override phpClass = 'App\\Models\\ContainerRegistry';
    static override fillable = ['host', 'username', 'password', 'user_id'];
    static override hidden = ['password'];
    static override casts = {
        password: 'encrypted',
    } as const;

    static readonly DOCKER_HUB = 'docker.io';
    /** A host name, or an IP address, with an optional port: no scheme, no path. */
    static readonly HOST_PATTERN = String.raw`/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/`;
    private static readonly HUB_ALIASES = ['docker.io', 'index.docker.io', 'registry-1.docker.io', 'hub.docker.com', 'registry.hub.docker.com'] as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    /** "ghcr.io" from "https://ghcr.io/acme/app", and every Docker Hub name as "docker.io". */
    static normalizeHost(host: unknown): unknown {
        if (typeof host !== 'string') return host;
        const h = host.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/\/.*$/s, '').replace(/\.$/, '');
        return (ContainerRegistry.HUB_ALIASES as readonly string[]).includes(h) ? ContainerRegistry.DOCKER_HUB : h;
    }

    label(): string {
        if (this.host === ContainerRegistry.DOCKER_HUB) return 'Docker Hub';
        if (this.host === 'ghcr.io') return 'GitHub Container Registry';
        return this.host;
    }
}
