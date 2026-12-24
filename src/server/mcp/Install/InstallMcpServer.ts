/**
 * App\Mcp\Install\InstallMcpServer: serveros.com/mcp installs ServerOS on someone's own server (or
 * their computer, to try it) through their AI app, with no account. It never runs anything
 * itself: it asks the questions, writes the exact commands for the AI app to run, and checks the
 * results from the internet.
 */
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { filterIp } from '@/server/laravel/ip';
import { McpServer } from '@/server/mcp/McpServer';
import { McpAnalytics } from '@/server/support/Mcp/McpAnalytics';
import { InstallChecks, installChecks } from './InstallChecks';
import { InstallPlan } from './InstallPlan';
import { PanelReleases } from './PanelReleases';

type Row = Record<string, unknown>;
type Answer = Row;

const isAssoc = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const isArray = (value: unknown): value is Row | unknown[] => typeof value === 'object' && value !== null;

/** mb_substr(trim($value), 0, $max) */
const cut = (value: string, max: number): string => Array.from(value.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '')).slice(0, max).join('');

export class InstallMcpServer {
    static readonly NAME = 'serveros';
    static readonly ANALYTICS_NAME = 'serveros-install';
    static readonly TITLE = 'ServerOS';

    /** Network checks (DNS, ports, the finished panel) per address, a minute. */
    private static readonly NETWORK_CHECKS_PER_MINUTE = 20;

    constructor(
        private readonly releases: PanelReleases = new PanelReleases(),
        private readonly checks: InstallChecks = installChecks(),
    ) {}

    async handle(payload: unknown, ip: string): Promise<Answer | Answer[] | null> {
        if (Array.isArray(payload) && payload.length > 0) {
            const answers: Answer[] = [];
            for (const message of payload) {
                const answer = await this.message(message, ip);
                if (answer !== null && Object.keys(answer).length > 0) answers.push(answer);
            }

            return answers.length === 0 ? null : answers;
        }

        return this.message(payload, ip);
    }

    static instructions(): string {
        return INSTRUCTIONS;
    }

    static tools(): Row[] {
        const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
        const network = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

        return [
            {
                name: 'plan_install',
                title: 'Plan the install',
                description:
                    'Start here. Pass what you know so far; it returns the questions still open (ask the person, then call it again with the answers), and once nothing is open, every step with the exact commands for this install. Changes nothing.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        target: {
                            type: 'string',
                            enum: InstallPlan.TARGETS,
                            description:
                                'server: a Linux server you reach over SSH. this_computer: the Linux server this AI app runs on. local: this computer, in Docker, just to try it.',
                        },
                        ssh: { type: 'string', description: 'For target server: how to SSH in, like root@203.0.113.10, deploy@host:2222, or a Host from ~/.ssh/config.' },
                        domain: { type: 'string', description: 'The panel’s address, like panel.example.com. Workspaces open on its subdomains.' },
                        email: { type: 'string', description: 'For Let’s Encrypt’s certificate notices.' },
                        tunnel: { type: 'boolean', description: 'True when the server is behind a Cloudflare Tunnel, with ports 80 and 443 closed.' },
                        gateway_host: { type: 'string', description: 'Behind a tunnel: the name machines connect to, pointing straight at the server, like gateway.example.com.' },
                        version: { type: 'string', description: 'A version to install, like 1.9.0. Leave out for the latest release.' },
                    },
                },
                annotations: readOnly,
            },
            {
                name: 'check_server',
                title: 'Check the server',
                description:
                    'Reads what the check command from plan_install printed (install.sh --check: system, CPUs, memory, disk, Docker, ports, public address) and says whether ServerOS can be installed there, what to fix first, and the server’s public address for the DNS records.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        report: { type: 'string', description: 'Everything the check command printed.' },
                        local: { type: 'boolean', description: 'True for a local install, on this computer to try it.' },
                    },
                    required: ['report'],
                },
                annotations: readOnly,
            },
            {
                name: 'check_dns',
                title: 'Check DNS',
                description:
                    'Looks up the panel’s domain and a subdomain of it from serveros.com: whether they point at the server, whether Cloudflare’s proxy is in the way, and exactly which records to add.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        domain: { type: 'string', description: 'The panel’s address, like panel.example.com.' },
                        server_ip: { type: 'string', description: 'The server’s public address, from check_server.' },
                        gateway_host: { type: 'string', description: 'Behind a Cloudflare Tunnel only: the name machines connect to.' },
                    },
                    required: ['domain'],
                },
                annotations: network,
            },
            {
                name: 'check_ports',
                title: 'Check the firewall',
                description:
                    'Tries the server’s ports 80, 443 and 8443 from serveros.com, to see whether the internet can reach them. Before the install, "gets through the firewall" is what you want; "no answer" means a firewall blocks it.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        host: { type: 'string', description: 'The server’s public address or domain.' },
                        installed: { type: 'boolean', description: 'True once ServerOS is running there, so something should answer.' },
                    },
                    required: ['host'],
                },
                annotations: network,
            },
            {
                name: 'check_panel',
                title: 'Check the panel',
                description: 'After the install: opens the panel over HTTPS from serveros.com and tries the gateway machines connect to, and says what’s wrong if either doesn’t answer.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        domain: { type: 'string', description: 'The panel’s address, like panel.example.com.' },
                    },
                    required: ['domain'],
                },
                annotations: network,
            },
            {
                name: 'get_release',
                title: 'The latest release',
                description: 'The newest ServerOS release on GitHub: its version, date, notes, and where the source and the install script are.',
                inputSchema: { type: 'object', properties: {} },
                annotations: network,
            },
        ];
    }

    static prompts(): Row[] {
        return [
            {
                name: 'install',
                title: 'Install ServerOS',
                description: 'Install ServerOS on your own server, or on this computer to try it.',
                arguments: [{ name: 'where', description: 'Optional: an SSH target (root@203.0.113.10), "this computer", or "local".', required: false }],
            },
        ];
    }

    private async message(message: unknown, ip: string): Promise<Answer | null> {
        if (!isArray(message) || !isAssoc(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
            const isResponse = isAssoc(message) && ((message.result !== undefined && message.result !== null) || (message.error !== undefined && message.error !== null));
            return isResponse ? null : McpServer.error(isAssoc(message) ? (message.id ?? null) : null, -32600, 'Invalid request.');
        }
        if (!('id' in message)) return null;

        const id = message.id;
        const params = isArray(message.params) ? (isAssoc(message.params) ? message.params : {}) : {};

        switch (message.method) {
            case 'initialize':
                return McpServer.result(id, this.initialize(params));
            case 'ping':
                return McpServer.result(id, {});
            case 'tools/list':
                return McpServer.result(id, { tools: InstallMcpServer.tools() });
            case 'tools/call':
                return McpAnalytics.track(InstallMcpServer.ANALYTICS_NAME, McpServer.VERSION, params, () => this.call(id, params, ip));
            case 'prompts/list':
                return McpServer.result(id, { prompts: InstallMcpServer.prompts() });
            case 'prompts/get':
                return this.prompt(id, params);
            case 'resources/list':
                return McpServer.result(id, { resources: [] });
            case 'resources/templates/list':
                return McpServer.result(id, { resourceTemplates: [] });
            default:
                return McpServer.error(id, -32601, `Method not found: ${message.method}`);
        }
    }

    private initialize(params: Row): Row {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : null;

        return {
            protocolVersion: asked !== null && McpServer.VERSIONS.includes(asked) ? asked : McpServer.VERSIONS[0],
            capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
            serverInfo: { name: InstallMcpServer.NAME, title: InstallMcpServer.TITLE, version: McpServer.VERSION },
            instructions: InstallMcpServer.instructions(),
        };
    }

    private prompt(id: unknown, params: Row): Answer {
        if (params.name !== 'install') return McpServer.error(id, -32602, 'Unknown prompt.');
        const args = isAssoc(params.arguments) ? params.arguments : {};
        const where = typeof args.where === 'string' ? cut(args.where, 200) : '';

        return McpServer.result(id, {
            description: 'Install ServerOS',
            messages: [
                {
                    role: 'user',
                    content: {
                        type: 'text',
                        text:
                            'Install ServerOS for me' +
                            (where !== '' ? ` (${where})` : '') +
                            '. Use the serveros MCP server: start with plan_install, ask me what it needs, check everything before you install, and show me the install command before you run it.',
                    },
                },
            ],
        });
    }

    private async call(id: unknown, params: Row, ip: string): Promise<Answer> {
        const name = typeof params.name === 'string' ? params.name : '';
        const args: Row = isArray(params.arguments) ? (isAssoc(params.arguments) ? params.arguments : {}) : {};
        const string = (key: string, max = 253): string | null => {
            const value = args[key];
            return typeof value === 'string' && cut(value, Number.MAX_SAFE_INTEGER) !== '' ? cut(value, max) : null;
        };

        if (['check_dns', 'check_ports', 'check_panel'].includes(name)) {
            const key = `mcp-install-network:${ip}`;
            if (await RateLimiter.tooManyAttempts(key, InstallMcpServer.NETWORK_CHECKS_PER_MINUTE)) {
                return McpServer.result(
                    id,
                    McpServer.content({ error: `That’s a lot of checks in a minute. Wait ${await RateLimiter.availableIn(key)} seconds and try again.` }, true),
                );
            }
            await RateLimiter.hit(key, 60);
        }

        let answer: Row | null = null;
        switch (name) {
            case 'plan_install':
                answer = McpServer.content(InstallPlan.make(args, await this.releases.latest()), false);
                break;
            case 'check_server': {
                const report = string('report', 8000);
                answer =
                    report === null
                        ? McpServer.content({ error: 'Pass everything the check command printed in report.' }, true)
                        : McpServer.content(this.checks.server(report, (args.local ?? false) === true), false);
                break;
            }
            case 'check_dns': {
                const domain = InstallPlan.domain(string('domain'));
                const serverIp = string('server_ip', 45);
                answer =
                    domain === null
                        ? McpServer.content({ error: 'Give the panel’s domain, like panel.example.com.' }, true)
                        : McpServer.content(await this.checks.dns(domain, serverIp !== null && filterIp(serverIp) ? serverIp : null, InstallPlan.domain(string('gateway_host'))), false);
                break;
            }
            case 'check_ports': {
                const host = this.host(string('host'));
                answer =
                    host === null
                        ? McpServer.content({ error: 'Give the server’s public address or domain in host.' }, true)
                        : McpServer.content(await this.checks.ports(host, (args.installed ?? false) === true), false);
                break;
            }
            case 'check_panel': {
                const domain = InstallPlan.domain(string('domain'));
                answer =
                    domain === null
                        ? McpServer.content({ error: 'Give the panel’s domain, like panel.example.com.' }, true)
                        : McpServer.content(await this.checks.panel(domain), false);
                break;
            }
            case 'get_release':
                answer = McpServer.content(await this.release(), false);
                break;
        }

        return answer === null ? McpServer.error(id, -32602, `Unknown tool: ${name}`) : McpServer.result(id, answer);
    }

    private host(value: string | null): string | null {
        if (value === null) return null;
        const bare = value.replace(/^[[\]]+|[[\]]+$/g, '');

        return filterIp(bare) ? bare : InstallPlan.domain(value);
    }

    private async release(): Promise<Row> {
        const release = await this.releases.latest();

        return {
            release: release ?? { version: 'latest', note: 'GitHub didn’t answer just now; the install takes the newest image anyway.' },
            source: `https://github.com/${PanelReleases.REPO}`,
            license: 'AGPL-3.0',
            image: PanelReleases.IMAGE,
            install_script: PanelReleases.SCRIPT,
            needs: 'A Linux server with 2 CPUs, 4 GB of memory and 20 GB of disk, a domain you can point at it (and its subdomains), and ports 80, 443 and 8443 open. Or a computer with Docker, to try it locally.',
            docs: `https://github.com/${PanelReleases.REPO}/blob/main/docs/self-hosting.md`,
        };
    }
}

/** InstallMcpServer::instructions(), copied from the PHP heredoc. */
const INSTRUCTIONS = "ServerOS is an open source panel for the servers people already rent: deploys from Git, backups, monitors, logs and updates, with an AI that finds what broke. This MCP server installs it, on the person's own Linux server (over their SSH) or on their computer to try it. It doesn't run anything itself: you run the commands with your own shell, and it tells you exactly what to run and checks the results from the internet.\n\nHow to install:\n1. Call plan_install with whatever the person already told you (none of it is required). It returns the questions still open. Ask them all at once if your app can show questions with choices (use the options it gives), then call plan_install again with every answer so far, until it says ready.\n2. Follow its steps in order. A step with \"run\" is a command for you to run; one with \"tool\" is a check for you to call here. Read every check's lines and fix what fails before going on.\n3. Before the install command itself, show it to the person and wait for a yes. The checks before it change nothing.\n4. Never ask for, accept or pass on passwords, private keys or tokens. Use the person's existing SSH access. When something needs a secret (a sudo password, a Cloudflare Tunnel token), give them the command to run themselves in their own terminal.\n5. The install takes a few minutes: run it with a long timeout. When it's done, give the person the panel's address and the setup code from its last lines.\nIf someone only asks what ServerOS is or what it needs, answer from get_release and plan_install without installing anything.";
