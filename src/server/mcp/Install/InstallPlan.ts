/**
 * App\Mcp\Install\InstallPlan: what the install MCP's plan_install answers: the questions still
 * open, then, once they're answered, every step with the exact command to run. The AI app runs
 * the commands itself; this only writes them.
 */
import { escapeshellarg } from '@/server/actions/Machines/CreateJoinCommand';
import { trim } from '@/server/laravel/php';
import { validateEmailValue } from '@/server/laravel/validation/email';
import type { PanelRelease } from './PanelReleases';
import { PanelReleases } from './PanelReleases';

type Row = Record<string, unknown>;
interface Ssh {
    display: string;
    args: string;
}

export class InstallPlan {
    static readonly TARGETS = ['server', 'this_computer', 'local'];

    static make(answers: Row, release: PanelRelease | null): Row {
        const target = InstallPlan.pick(answers.target ?? null, InstallPlan.TARGETS);
        const ssh = InstallPlan.ssh(answers.ssh ?? null);
        let domain = InstallPlan.domain(answers.domain ?? null);
        const email = InstallPlan.email(answers.email ?? null);
        const tunnel = (answers.tunnel ?? false) === true;
        const gateway = InstallPlan.domain(answers.gateway_host ?? null);
        const pinned = InstallPlan.version(answers.version ?? null);
        const version = pinned ?? release?.version ?? null;

        const problems: string[] = [];
        if (typeof answers.ssh === 'string' && answers.ssh !== '' && ssh === null) {
            problems.push('ssh: give it as user@host, user@host:port, or a Host name from ~/.ssh/config.');
        }
        if (typeof answers.domain === 'string' && answers.domain !== '' && domain === null) {
            problems.push('domain: give just the name, like panel.example.com (no https://, no path).');
        }
        if (target === 'local' && domain !== null && !InstallPlan.localName(domain)) {
            problems.push('domain: a local panel answers on a .localhost name, like serveros.localhost. Leave domain out for the default.');
            domain = null;
        }
        if (typeof answers.email === 'string' && answers.email !== '' && email === null) {
            problems.push('email: that isn’t an email address.');
        }

        const questions = InstallPlan.questions(target, ssh, domain, email, tunnel, gateway);
        const filled: Row = {
            target,
            ssh: ssh === null ? null : ssh.display,
            domain: target === 'local' ? (domain ?? 'serveros.localhost') : domain,
            email,
            tunnel: tunnel || null,
            gateway_host: gateway,
            version: pinned,
        };
        const plan: Row = {
            release: release === null ? { version: 'latest', note: 'GitHub didn’t answer, so this installs the newest image.' } : release,
            answers: Object.fromEntries(Object.entries(filled).filter(([, value]) => value !== null)),
        };
        if (problems.length > 0) plan.problems = problems;

        if (questions.length > 0) {
            return {
                ...plan,
                ready: false,
                questions,
                next: 'Ask the person these, all at once if your app can show questions with choices, then call plan_install again with every answer so far.',
            };
        }

        return { ...plan, ready: true, ...InstallPlan.steps(String(target ?? ''), ssh, domain, email, tunnel ? gateway : null, version) };
    }

    private static questions(target: string | null, ssh: Ssh | null, domain: string | null, email: string | null, tunnel: boolean, gateway: string | null): Row[] {
        const questions: Row[] = [];
        if (target === null) {
            questions.push({
                id: 'target',
                question: 'Where should ServerOS run?',
                options: [
                    { value: 'server', label: 'On a server I reach over SSH', description: 'A VPS or dedicated server with Linux. The usual choice: your machines connect to it from anywhere.' },
                    { value: 'this_computer', label: 'On this computer, which is a server', description: 'You’re running this AI app on the Linux server itself.' },
                    { value: 'local', label: 'On this computer, just to try it', description: 'Runs in Docker at serveros.localhost. Nothing to set up, but machines on the internet can’t connect to it.' },
                ],
            });

            return questions;
        }

        if (target === 'server' && ssh === null) {
            questions.push({
                id: 'ssh',
                question: 'How do you SSH into the server?',
                example: 'root@203.0.113.10, deploy@myserver.com:2222, or a Host name from your ~/.ssh/config',
                why: 'Commands run on it over your own SSH access. Use a key that already works; never paste a password into the chat.',
            });
        }

        if (target === 'local') return questions;

        if (domain === null) {
            questions.push({
                id: 'domain',
                question: 'What address should the panel have?',
                example: 'panel.example.com',
                why: 'The panel answers on it and every workspace on a subdomain of it (acme.panel.example.com), so you’ll point it and *.panel.example.com at the server.',
            });
        }

        if (!tunnel && email === null) {
            questions.push({
                id: 'email',
                question: 'Which email should get certificate notices?',
                example: 'you@example.com',
                why: 'Let’s Encrypt makes the panel’s HTTPS certificates for free and emails this address only if one is about to run out.',
            });
            questions.push({
                id: 'tunnel',
                optional: true,
                default: false,
                question: 'Can ports 80, 443 and 8443 be open on the server?',
                options: [
                    { value: false, label: 'Yes, open them', description: 'The usual setup: the panel gets free certificates from Let’s Encrypt.' },
                    { value: true, label: 'No, it’s behind a Cloudflare Tunnel', description: 'Cloudflare carries the panel’s traffic; machines still connect to port 8443 on a name of its own.' },
                ],
            });
        }

        if (tunnel && gateway === null) {
            questions.push({
                id: 'gateway_host',
                question: 'Which name should machines connect to?',
                example: 'gateway.example.com',
                why: 'Machines connect with their own certificates, which Cloudflare’s proxy can’t pass on, so they need a name pointing straight at the server (DNS only), on port 8443.',
            });
        }

        return questions;
    }

    private static steps(target: string, ssh: Ssh | null, domainAnswer: string | null, email: string | null, gateway: string | null, version: string | null): Row {
        const script = PanelReleases.SCRIPT;
        const local = target === 'local';
        const domain = local ? (domainAnswer ?? 'serveros.localhost') : String(domainAnswer ?? '');
        const versionFlag = version === null ? '' : ` --version=${version}`;

        const on = (command: string): string => (target === 'server' && ssh !== null ? `ssh ${ssh.args} ${escapeshellarg(command)}` : command);
        const onTty = (command: string): string => (target === 'server' && ssh !== null ? `ssh -t ${ssh.args} ${escapeshellarg(command)}` : command);

        const checkCommand = on(`curl -fsSL ${script} | bash -s -- --check` + (local ? ' --local' : ''));

        if (local) {
            const install = `curl -fsSL ${script} | bash -s -- --local` + (domain !== 'serveros.localhost' ? ` --domain=${domain}` : '') + versionFlag;

            return {
                steps: [
                    { step: 1, title: 'Check this computer', run: checkCommand, then: 'Call check_server with everything it printed and local: true.' },
                    { step: 2, title: 'Install', run: install, takes: 'A few minutes the first time (it downloads the image). Run it with a long timeout.', then: 'Its last lines have the address and the setup code.' },
                    {
                        step: 3,
                        title: 'Open it',
                        tell_the_person: `Open https://${domain} in Chrome or Firefox (Safari doesn’t open .localhost subdomains), accept the certificate warning (it was made on this computer), enter the setup code and follow the steps.`,
                    },
                ],
                notes: [
                    'Ports 80 and 443 must be free on this computer. If another web server holds them (Herd, Valet, MAMP, nginx), stop it while you try ServerOS.',
                    'A local panel is for trying ServerOS. Machines on the internet can’t connect to it.',
                    'Stop it with: cd ~/serveros && docker compose down. Remove it with: cd ~/serveros && docker compose down -v && rm -rf ~/serveros',
                ],
            };
        }

        const flags = gateway !== null ? ` --domain=${domain} --gateway-host=${gateway} --tunnel-token="$CLOUDFLARE_TUNNEL_TOKEN"${versionFlag}` : ` --domain=${domain} --email=${email ?? ''}${versionFlag}`;
        const install = onTty(`curl -fsSL ${script} | sudo bash -s --${flags}`);
        const where = target === 'server' ? 'on the server' : 'here';

        const dnsWith = Object.fromEntries(Object.entries({ domain, server_ip: 'the address check_server found', gateway_host: gateway }).filter(([, value]) => Boolean(value)));
        const steps = [
            {
                step: 1,
                title: 'Check the server',
                run: checkCommand,
                changes_nothing: true,
                then: 'Call check_server with everything it printed. It says whether the server is ready and gives its public address.',
            },
            {
                step: 2,
                title: 'Check DNS',
                tool: 'check_dns',
                with: dnsWith,
                then: 'If records are missing, tell the person exactly which to add (check_dns lists them) and wait until they say they’re done, then check again. New records can take a few minutes.',
            },
            {
                step: 3,
                title: 'Check the firewall',
                tool: 'check_ports',
                with: { host: 'the address check_server found' },
                then: 'Any port marked blocked has to be opened in the server’s and the provider’s firewall first.',
            },
            {
                step: 4,
                title: 'Install',
                run: install,
                confirm_first: `Show the person this command and what it does (installs Docker if needed, then ServerOS ${where}, in /opt/serveros) and run it only after they say yes.`,
                takes: '3 to 10 minutes. Run it with a long timeout, and keep its output.',
                then: 'Its last lines show the setup code. If it fails, show the person the error line as it is.',
            },
            { step: 5, title: 'Check it from the internet', tool: 'check_panel', with: { domain } },
            {
                step: 6,
                title: 'Hand over',
                tell_the_person: `Open https://${domain}, enter the setup code, and follow the steps: the database and address are already done; then email (can be skipped), your account and your first workspace. The welcome page has the command to connect the first machine.`,
            },
        ];

        const notes = [
            'If check_server says sudo needs a password, don’t run step 4 yourself: give the person the command to run in their own terminal, and carry on from step 5 when they say it finished.',
            'Running the install again later is safe: it keeps the settings and data and brings ServerOS up to date.',
        ];
        if (gateway !== null) {
            notes.unshift(
                'The install needs the Cloudflare Tunnel token. It’s a secret: have the person run step 4 themselves, with CLOUDFLARE_TUNNEL_TOKEN set in their own terminal (export CLOUDFLARE_TUNNEL_TOKEN=... on the server), and never paste it into the chat.',
            );
        }

        return {
            steps,
            notes,
            afterwards: {
                status: on('serveros-panel status'),
                logs: on('serveros-panel logs web'),
                setup_code: on('sudo serveros-panel setup-code'),
                upgrade: on('sudo serveros-panel upgrade'),
                backup: on('sudo serveros-panel backup'),
            },
        };
    }

    private static pick(value: unknown, allowed: string[]): string | null {
        return typeof value === 'string' && allowed.includes(value) ? value : null;
    }

    static domain(value: unknown): string | null {
        if (typeof value !== 'string') return null;
        const name = trim(value).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');

        return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(name) && name.length <= 253 ? name : null;
    }

    private static localName(domain: string): boolean {
        return domain === 'localhost' || domain.endsWith('.localhost');
    }

    private static email(value: unknown): string | null {
        if (typeof value !== 'string') return null;
        const email = trim(value);

        return validateEmailValue(email, ['filter']) && /^[A-Za-z0-9._%+@-]+$/.test(email) ? email : null;
    }

    private static version(value: unknown): string | null {
        const m = typeof value === 'string' ? /^v?(\d+\.\d+\.\d+(?:\.\d+)?)$/.exec(trim(value)) : null;
        return m === null ? null : m[1];
    }

    private static ssh(value: unknown): Ssh | null {
        const m =
            typeof value === 'string' ? /^(?:ssh\s+)?(?:([a-z_][a-z0-9_.-]{0,31})@)?([A-Za-z0-9][A-Za-z0-9.-]{0,252}|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$/.exec(trim(value)) : null;
        if (m === null) return null;
        const user = m[1] !== undefined && m[1] !== '' ? `${m[1]}@` : '';
        const host = m[2].replace(/^[[\]]+|[[\]]+$/g, '');
        const port = m[3] !== undefined ? Number.parseInt(m[3], 10) : null;
        if (port !== null && (port < 1 || port > 65535)) return null;

        return {
            display: user + host + (port === null ? '' : `:${port}`),
            args: (port === null || port === 22 ? '' : `-p ${port} `) + user + host,
        };
    }
}
