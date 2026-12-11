/**
 * App\Support\Integrations\Capability (app/Support/Integrations/Capability.php): what a
 * provider can do, with the words the account page and the connect dialog show.
 * A PHP backed enum: each case is one shared instance, so `===` compares like PHP.
 *
 *   Capability.Servers.value          // 'servers'
 *   Capability.tryFrom('dns')?.label() // 'Point domains'
 */
import { __ } from '@/server/laravel/translator';

export class Capability {
    /**
     * One set of cases per process (on globalThis). A production build gives each route bundle its
     * own copy of this module, while providers live in the shared container: a provider's cases and
     * the page's `Capability.CreateServers` must be the same objects, or `===` and `includes()`
     * miss (the account page hid "New server" on a full page load).
     */
    private static readonly byValue: Map<string, Capability> = ((globalThis as unknown as Record<symbol, Map<string, Capability> | undefined>)[
        Symbol.for('serveros.integrations.capabilities')
    ] ??= new Map<string, Capability>());

    private constructor(
        readonly value: string,
        private readonly labelText: string,
        private readonly descriptionText: string,
    ) {}

    /** The process's case for `value`, made the first time any copy asks. */
    private static of(value: string, labelText: string, descriptionText: string): Capability {
        let found = Capability.byValue.get(value);
        if (found === undefined) {
            found = new Capability(value, labelText, descriptionText);
            Capability.byValue.set(value, found);
        }
        return found;
    }

    static readonly Servers = Capability.of('servers', 'Link machines', 'Matches its servers to your machines by IP address, and lists the ones that aren’t in ServerOS yet.');
    static readonly CreateServers = Capability.of('create_servers', 'Make servers', 'Makes a server that installs ServerOS as it starts, so it joins on its own.');
    static readonly Resize = Capability.of('resize', 'Resize', 'Moves a linked machine to a bigger or smaller server type.');
    static readonly Power = Capability.of('power', 'Restart and power cycle', 'Restarts a linked machine, or cuts its power and starts it again, even when its daemon is offline.');
    static readonly Snapshots = Capability.of('snapshots', 'Snapshots', 'Takes, lists and deletes snapshots of a linked machine’s disk.');
    static readonly DeleteServers = Capability.of('delete_servers', 'Delete servers', 'Deletes a linked machine’s server for good.');
    static readonly Repositories = Capability.of('repositories', 'Deploy its projects', 'Lists its projects when you deploy, clones private ones and shows each deploy’s commit message.');
    static readonly PushDeploys = Capability.of('push_deploys', 'Deploy each push', 'Adds a webhook to a project when one of its apps deploys each push, and takes it off again when none does.');
    static readonly Images = Capability.of('images', 'Deploy its images', 'Lists its repositories and tags when you deploy, pulls private images with its login, and shows when an app’s tag has a newer image.');
    static readonly Dns = Capability.of('dns', 'Point domains', 'Adds or updates the DNS record for each app’s domain as it deploys, and removes the ones it added when the domain goes.');
    static readonly PurgeCache = Capability.of('purge_cache', 'Purge cache', 'Purges an app’s hostnames from Cloudflare’s cache after each deploy, or when you ask.');
    static readonly Releases = Capability.of('releases', 'Releases for each deploy', 'Makes a Sentry release with the commit each time an app deploys, marks it deployed, and marks the older one deployed again on a roll back. The Deploys card shows new issues since each one.');
    static readonly Pages = Capability.of('pages', 'Page whoever is on call', 'Triggers an alert when a monitor goes down, a machine stops reporting or an exploited critical CVE turns up, and resolves it when it’s fixed.');
    static readonly Issues = Capability.of('issues', 'Issues for what breaks', 'Opens an issue when a monitor stays down, a machine stays offline or a critical CVE turns up, comments as it changes and closes it when it’s fixed.');
    static readonly Tailnet = Capability.of('tailnet', 'Put machines on the tailnet', 'Installs Tailscale on a machine with a one-off key, matches each device to its machine and shows its tailnet address, and takes machines off again.');
    static readonly Netbird = Capability.of('netbird', 'View NetBird peers', 'Shows each peer’s NetBird address, connection status, and matching ServerOS machine.');
    static readonly Workflows = Capability.of('workflows', 'Start its workflows', 'A workflow step starts one of its workflows through its webhook with what happened, and can wait for its answer and use it in later steps.');
    static readonly ServerOsApi = Capability.of('serveros_api', 'Call ServerOS from it', 'Makes a starter workflow in it that calls the ServerOS API with a read-only key, and shows how its HTTP Request node calls ServerOS.');
    static readonly Metrics = Capability.of('metrics', 'Machine metrics', 'Machine, service and monitor metrics, sent every minute or scraped by your own Prometheus.');
    static readonly Dashboards = Capability.of('dashboards', 'A dashboard for the workspace', 'Makes a dashboard of the workspace’s machines, services and monitors, and updates it when you ask.');
    static readonly AskAi = Capability.of('ask_ai', 'Ask AI on your key', 'The assistant runs on your key when you pick it, and its chats can pick any of the key’s models.');
    static readonly ServerFixes = Capability.of('server_fixes', 'Server fixes', 'Looks into a problem on a machine with your model and proposes the steps to fix it.');
    static readonly Readmes = Capability.of('readmes', 'Machine readmes', 'Writes each machine’s readme with your model.');
    static readonly CodingAgents = Capability.of('coding_agents', 'Coding agents', 'Agents and workflow agent steps get the key when they run, so they bill to your account.');
    static readonly TokenUsage = Capability.of('token_usage', 'Token usage', 'Counts the tokens each feature uses on the key, by model, for the last 30 days.');
    static readonly BackupStorage = Capability.of('backup_storage', 'Store backups', 'Makes a private bucket for your backups with a key that can only reach it, sets how long backups stay, and shows how much is stored.');
    static readonly ChannelAlerts = Capability.of('channel_alerts', 'Alerts in a channel', 'Posts each alert to the channel you pick, and changes a monitor or machine alert to fixed when it’s back.');
    static readonly DeployNotices = Capability.of('deploy_notices', 'Deploy notices', 'Posts each deploy to the channel you pick, with a button to roll back to the version before.');
    static readonly AlertButtons = Capability.of('alert_buttons', 'Act from the alert', 'Check now, Restart the service behind a monitor and Mute 1 hour run as the person who presses them, when their role can manage machines.');
    static readonly SlashCommand = Capability.of('slash_command', 'The /serveros command', 'Shows what’s up and down, one machine, and deploys an app’s latest code after you confirm.');
    static readonly ChatCommands = Capability.of('chat_commands', 'Slash commands', '/status, /machine, /checknow and /mute in the chat: anyone who sees the alerts can read, and changes need a linked account whose role can manage machines.');
    static readonly SecretsMount = Capability.of('secrets_mount', 'Check the secrets mount', 'Signs in with an AppRole or a token and checks it can see the key-value mount your secrets are in.');
    static readonly SecretSettings = Capability.of('secret_settings', 'Settings from secrets', 'An app’s setting can point at a secret instead of holding its value, like bao://secret/shop#DB_PASSWORD. The machine fetches it when the app deploys. ServerOS never sees the value. Anyone who can deploy can use any secret this sign-in can read, so give its policy only the secrets apps need.');
    static readonly LoadBalancers = Capability.of('load_balancers', 'Load balancers', 'Distributes traffic for a scaled app across its machines with health checks, adding and removing origins as copies scale.');
    static readonly ImportServices = Capability.of('import_services', 'Import its services', 'Lists every project and service it can see, and imports the ones you pick so they show with your other services.');
    static readonly ServiceUsage = Capability.of('service_usage', 'Usage and cost', 'Keeps each imported service’s status, CPU, memory, storage and network up to date, and what it has cost this billing period.');
    static readonly ManageServices = Capability.of('manage_services', 'Restart, redeploy and resize', 'Restarts, redeploys, rolls back and stops an imported service, and changes its CPU, memory and replicas.');
    static readonly CreateServices = Capability.of('create_services', 'Make and delete services', 'Makes a service from an image, a GitHub repository or a database template in a project you pick, imports it, and deletes services at Railway.');

    static cases(): Capability[] {
        return [...Capability.byValue.values()];
    }

    static from(value: string): Capability {
        const found = Capability.byValue.get(value);
        if (found === undefined) throw new Error(`"${value}" is not a valid backing value for enum App\\Support\\Integrations\\Capability`);
        return found;
    }

    static tryFrom(value: string): Capability | null {
        return Capability.byValue.get(value) ?? null;
    }

    label(): string {
        return __(this.labelText);
    }

    description(): string {
        return __(this.descriptionText);
    }

    toArray(): { key: string; label: string; description: string } {
        return { key: this.value, label: this.label(), description: this.description() };
    }
}
