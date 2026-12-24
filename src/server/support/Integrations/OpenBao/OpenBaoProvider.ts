/**
 * App\Support\Integrations\OpenBao\OpenBaoProvider: OpenBao, one you run yourself. A
 * workspace connects it with an AppRole or a token whose policy reads one key-value mount.
 * Connecting signs in and checks the sign-in can see the mount. Deploys request wrapped
 * secrets, and scheduled checks read metadata.
 */
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { AppRemote } from '@/server/models/AppRemote';
import type { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { PinnedAddress } from '../PinnedAddress';
import { Provider, type ProviderContract } from '../Provider';
import { OpenBaoClient } from './OpenBaoClient';

const PATH = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;

export class OpenBaoProvider extends Provider {
    static readonly DEFAULT_MOUNT = 'secret';
    static readonly DEFAULT_AUTH_MOUNT = 'approle';

    override readonly contracts: readonly ProviderContract[] = [];

    key(): string {
        return 'openbao';
    }

    name(): string {
        return 'OpenBao';
    }

    override ability(): string {
        return 'manageSettings';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'url',
                label: Provider.t('OpenBao address'),
                secret: false,
                help: Provider.t('The address OpenBao’s API answers at, like https://bao.example.com:8200.'),
                placeholder: 'https://bao.example.com:8200',
                rules: ['required', 'string', 'max:200'],
            }),
            new ConnectField({
                key: 'role_id',
                label: Provider.t('AppRole role ID'),
                secret: false,
                help: Provider.t('Only for an AppRole. Leave it empty to sign in with a token.'),
                rules: ['nullable', 'string', 'max:200', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'auth_mount',
                label: Provider.t('AppRole path'),
                secret: false,
                help: Provider.t('Only for an AppRole turned on at another path than approle, like apps-approle for auth/apps-approle.'),
                placeholder: OpenBaoProvider.DEFAULT_AUTH_MOUNT,
                rules: ['nullable', 'string', 'max:100'],
                value: OpenBaoProvider.DEFAULT_AUTH_MOUNT,
            }),
            new ConnectField({
                key: 'secret',
                label: Provider.t('AppRole secret ID or token'),
                help: Provider.t('The AppRole’s secret ID, or a token. Give it the default policy and one that only reads the mount below. A root token is refused. Connecting and each Check again sign in with the secret ID, so make it with no use limit; a TTL is fine.'),
                link: 'https://openbao.org/docs/auth/approle/',
                linkLabel: Provider.t('How AppRole works'),
                placeholder: Provider.t('Paste the secret ID or token'),
                rules: ['required', 'string', 'min:8', 'max:500', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'mount',
                label: Provider.t('Secrets mount'),
                secret: false,
                help: Provider.t('The key-value mount your secrets are in.'),
                placeholder: OpenBaoProvider.DEFAULT_MOUNT,
                rules: ['nullable', 'string', 'max:100'],
                value: OpenBaoProvider.DEFAULT_MOUNT,
            }),
            new ConnectField({
                key: 'namespace',
                label: Provider.t('Namespace'),
                secret: false,
                help: Provider.t('Only if you use namespaces. Leave it empty for the root namespace.'),
                rules: ['nullable', 'string', 'max:200'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.SecretsMount, Capability.SecretSettings];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const address = OpenBaoClient.normalise(credentials.url ?? null);
        if (address === null) throw new IntegrationFailed(Provider.t('That isn’t an OpenBao address. Use the https:// address its API answers at.'), IntegrationFailed.INVALID, null, 'url');
        const mount = OpenBaoProvider.path(credentials.mount ?? null, OpenBaoProvider.DEFAULT_MOUNT);
        if (mount === null) throw IntegrationFailed.hint(Provider.t('Use the mount’s path, like secret or apps/kv.'), IntegrationFailed.INVALID, null, 'mount');
        const namespace = OpenBaoProvider.path(credentials.namespace ?? null, '');
        // No longer than machines take (the daemon's valid_namespace), since they send it too.
        if (namespace === null || Buffer.byteLength(namespace) > 256) throw IntegrationFailed.hint(Provider.t('Use the namespace’s path, like team-a or team-a/prod.'), IntegrationFailed.INVALID, null, 'namespace');
        // Taken as it is, never with a leading auth/ dropped: Check again reads back what was saved, so dropping one would turn a path saved as auth/team-login into team-login.
        const authMount = OpenBaoProvider.path(credentials.auth_mount ?? null, OpenBaoProvider.DEFAULT_AUTH_MOUNT);
        if (authMount === null) throw IntegrationFailed.hint(Provider.t('Use the AppRole’s path, like approle or apps-approle.'), IntegrationFailed.INVALID, null, 'auth_mount');
        const roleId = String(credentials.role_id ?? '').trim();
        const secret = String(credentials.secret ?? '');

        let client = new OpenBaoClient(address, '', namespace === '' ? null : namespace);
        let health: Record<string, unknown>;
        try {
            health = await client.health();
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            throw e.status !== null && e.status < 500
                ? IntegrationFailed.hint(Provider.t('That address answered, but not the way OpenBao does. Check it’s your OpenBao’s API address.'), IntegrationFailed.INVALID, e.status, 'url')
                : new IntegrationFailed(e.message, e.reason, e.status, 'url', e.hint);
        }
        const version = health.version ?? null;
        if (typeof version !== 'string' || version === '') {
            throw new IntegrationFailed(Provider.t('That address answered, but not the way OpenBao does. Check it’s your OpenBao’s API address.'), IntegrationFailed.INVALID, null, 'url');
        }
        if ((health.initialized ?? true) === false) {
            throw IntegrationFailed.hint(Provider.t('That OpenBao isn’t set up yet. Initialize it, then try again.'), IntegrationFailed.UNAVAILABLE, null, 'url');
        }
        if ((health.sealed ?? false) === true) {
            throw IntegrationFailed.hint(Provider.t('That OpenBao is sealed. Unseal it, then try again.'), IntegrationFailed.UNAVAILABLE, null, 'url');
        }

        let expires: string | null = null;
        let policies: string[];
        if (roleId !== '') {
            const login = await client.login(roleId, secret, authMount);
            client = client.withToken(login.token);
            policies = login.policies;
        } else {
            client = client.withToken(secret);
            ({ policies, expires } = await client.lookup());
        }

        let kv: number;
        try {
            if (policies.includes('root')) {
                throw IntegrationFailed.hint(Provider.t('That signs in as root. Use an AppRole or token with a policy that only reads your secrets mount.'), IntegrationFailed.PERMISSION, null, 'secret');
            }
            kv = await this.keyValue(client, mount);
        } finally {
            if (roleId !== '') await client.revokeSelf();
        }

        return new ConnectedAccount(
            PinnedAddress.host(address),
            {
                address,
                version,
                cluster: typeof health.cluster_name === 'string' ? health.cluster_name : null,
                auth: roleId !== '' ? 'approle' : 'token',
                auth_mount: roleId !== '' ? authMount : null,
                mount,
                kv,
                namespace: namespace === '' ? null : namespace,
                policies: policies.join(', '),
                expires,
            },
            { url: address, mount, namespace, auth_mount: authMount },
        );
    }

    static plainHttp(integration: Integration): boolean {
        return !String(integration.meta?.address ?? integration.credential('url')).startsWith('https://');
    }

    override attention(integration: Integration): string | null {
        return OpenBaoProvider.plainHttp(integration) ? Provider.t('Needs an https address') : null;
    }

    override async summary(integration: Integration): Promise<string> {
        return Provider.t(':mount on :host', {
            mount: String(integration.meta?.mount ?? OpenBaoProvider.DEFAULT_MOUNT),
            host: PinnedAddress.host(String(integration.meta?.address ?? integration.credential('url'))),
        });
    }

    override async usage(integration: Integration): Promise<string[]> {
        // where('meta->integration', id): read here, the same entries in the same order on every database.
        const reads = (await Activity.query().where('workspace_id', integration.workspace_id).where('action', 'secret.read').orderByDesc('id').get()).filter(
            (read) => (read.meta as Record<string, unknown> | null)?.integration === integration.id,
        );
        const last = reads[0] ?? null;
        if (last === null) {
            return [Provider.t('No app reads its settings from it yet. Point one at a secret, like bao://:mount/shop#DB_PASSWORD.', { mount: String(integration.meta?.mount ?? OpenBaoProvider.DEFAULT_MOUNT) })];
        }
        // An app is its name on its machine: two apps called shop on two machines are two. Its copies on
        // other machines (AppNodes) read for it there, so they count as the app on its own machine.
        const since = now().subDays(30);
        const recent = reads.filter((read) => read.created_at !== null && read.created_at.gte(since));
        const machines = [...new Set(recent.map((read) => read.machine_id).filter((id): id is number => id !== null))];
        const services = [...new Set(recent.map((read) => read.subject).filter((subject): subject is string => subject !== null && subject !== ''))];
        const copies = new Map<string, number>();
        if (machines.length > 0 && services.length > 0) {
            for (const copy of await AppRemote.query().whereIn('node_machine_id', machines).whereIn('service', services).get()) {
                copies.set(copy.node_machine_id + '|' + copy.service, copy.machine_id);
            }
        }
        const apps = new Set(recent.map((read) => (copies.get(read.machine_id + '|' + read.subject) ?? read.machine_id) + '|' + read.subject)).size;
        const machine = await last.related<Machine | null>('machine');
        const { SecretRotation } = await import('./SecretRotation');
        const waiting = await SecretRotation.waiting(integration);

        return [
            ...waiting.map((app) => Provider.t(':app on :machine was deployed with an older version of :secrets. Deploy it again to pick up the change.', {
                app: app.service, machine: app.machine, secrets: app.secrets.join(', '),
            })),
            apps === 1 ? Provider.t('1 app read its settings from it in the last 30 days.') : Provider.t(':count apps read their settings from it in the last 30 days.', { count: apps }),
            Provider.t('Last: :app on :machine, :when. The activity log has every read, and OpenBao’s own audit log shows the machine unwrapping it.', {
                app: String(last.subject ?? ''),
                machine: machine?.name ?? Provider.t('a machine'),
                when: last.created_at?.diffForHumans() ?? '',
            }),
        ];
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = integration.meta ?? {};
        const authMount = meta.auth_mount;
        const facts = [
            { label: Provider.t('Address'), value: PinnedAddress.host(String(meta.address ?? integration.credential('url'))) },
            { label: Provider.t('Version'), value: String(meta.version ?? '') },
            {
                label: Provider.t('Signs in with'),
                value:
                    (meta.auth ?? '') !== 'approle'
                        ? Provider.t('Access token')
                        : typeof authMount === 'string' && authMount !== OpenBaoProvider.DEFAULT_AUTH_MOUNT
                          ? Provider.t('AppRole at auth/:path', { path: authMount })
                          : 'AppRole',
            },
            { label: Provider.t('Secrets mount'), value: Provider.t(':mount (key-value version :version)', { mount: String(meta.mount ?? ''), version: Math.trunc(Number(meta.kv ?? 2)) || 0 }) },
        ];
        if (typeof meta.namespace === 'string') facts.push({ label: Provider.t('Namespace'), value: meta.namespace });
        if ((meta.policies ?? '') !== '') facts.push({ label: Provider.t('Policies'), value: String(meta.policies) });
        if (typeof meta.expires === 'string') {
            // What the last check saw: nothing renews the token yet.
            const expires = Carbon.parse(meta.expires);
            facts.push({ label: expires.isPast() ? Provider.t('Token ran out') : Provider.t('Token runs out'), value: expires.diffForHumans() });
        }

        return facts;
    }

    /**
     * The mount's key-value version, once the sign-in is seen to reach it. It proves the
     * sign-in can see the mount, not that it can read a secret there. @throws IntegrationFailed
     */
    private async keyValue(client: OpenBaoClient, mount: string): Promise<number> {
        let found: { path: string; type: string; version: number };
        try {
            found = await client.mount(mount);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            if (e.field !== null) throw e; // the namespace or the address, said already
            if (e.status === 403) {
                throw new IntegrationFailed(Provider.t('That sign-in can’t see :mount. Give its policy read on that mount, or check the mount’s path.', { mount }), IntegrationFailed.PERMISSION, 403, 'mount', Provider.t('That sign-in can’t see that mount. Give its policy read on it, or check the mount’s path.'));
            }
            if (e.status === 400 || e.status === 404) {
                throw new IntegrationFailed(Provider.t('OpenBao has no mount at :mount.', { mount }), IntegrationFailed.NOT_FOUND, e.status, 'mount', Provider.t('OpenBao has no mount at that path.'));
            }
            throw e;
        }
        if (found.path !== '' && found.path !== mount) {
            throw new IntegrationFailed(Provider.t(':mount is inside the mount :path. Use :path.', { mount, path: found.path }), IntegrationFailed.INVALID, null, 'mount', Provider.t('That path is inside another mount. Use the mount’s own path.'));
        }
        if (found.type !== 'kv') {
            throw new IntegrationFailed(Provider.t(':mount isn’t a key-value mount. Use the mount your secrets are in.', { mount }), IntegrationFailed.INVALID, null, 'mount', Provider.t('That isn’t a key-value mount. Use the mount your secrets are in.'));
        }

        return found.version;
    }

    /** A mount or namespace path without its slashes, `fallback` when empty, null when it isn't one. */
    private static path(value: string | null, fallback: string): string | null {
        const trimmed = String(value ?? '').replace(/^[ \t\n/]+|[ \t\n/]+$/g, '');
        if (trimmed === '') return fallback;

        return PATH.test(trimmed) ? trimmed : null;
    }
}
