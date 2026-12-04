/**
 * App\Support\ServiceTemplates\TemplateGuide (app/Support/ServiceTemplates/TemplateGuide.php):
 * the "how to deploy X on your own server" page a template gets, as data.
 */
import { rtrim } from '@/server/laravel/php';
import { filled } from '@/server/support/Deploys/php';
import type { ServiceTemplate } from './ServiceTemplate';

type Pair = [string, string];

export interface TemplateGuidePage {
    slug: string;
    name: string;
    icon: string;
    category: string;
    kind: string;
    title: string;
    description: string;
    lead: string;
    intro: string;
    settings: Pair[];
    steps: Pair[];
    byHand: string;
    files: Pair[];
    commands: string;
    notes: string | null;
    faq: Pair[];
}

const TITLES: Record<string, string> = {
    'static-site': 'How to deploy a static site on your own server',
    'vite-spa': 'How to deploy a Vite app on your own server',
    'custom-dockerfile': 'How to deploy any Dockerfile on your own server',
    'compose-file': 'How to deploy a Docker Compose file on your own server',
};

const BRIDGE = '172.17.0.1';

const RANDOM_DEFAULT = /^\{(random|base64):\d+\}$/;

export class TemplateGuide {
    static readonly phpClass = 'App\\Support\\ServiceTemplates\\TemplateGuide';

    static for(template: ServiceTemplate): TemplateGuidePage {
        const guide = new TemplateGuide(template);

        return {
            slug: template.slug,
            name: template.name,
            icon: template.icon,
            category: template.category,
            kind: template.kind,
            title: guide.title(),
            description: guide.metaDescription(),
            lead: template.description,
            intro: guide.intro(),
            settings: guide.settings(),
            steps: guide.steps(),
            byHand: guide.byHand(),
            files: guide.files(),
            commands: guide.commands(),
            notes: template.notes === null ? null : template.notes.split('{bridge}').join(`Docker's bridge address (usually ${BRIDGE})`),
            faq: guide.faq(),
        };
    }

    private constructor(private readonly template: ServiceTemplate) {}

    private isGame(): boolean {
        return this.template.category === 'Game servers';
    }

    private compose(): string {
        return this.template.files['compose.yaml'] ?? '';
    }

    title(): string {
        const name = this.template.name;

        if (TITLES[this.template.slug] !== undefined) {
            return TITLES[this.template.slug];
        }
        const plain = name.split(': ').join(' ');
        const a = /^([AEIO]|Un)/i.test(plain) ? 'an' : 'a';

        if (this.template.isApp()) return `How to deploy ${a} ${plain} app on your own server`;
        if (this.isGame()) return `How to host ${a} ${plain} server`;
        if (this.template.category === 'Databases') return `How to run ${name} on your own server`;

        return `How to self-host ${name}`;
    }

    private metaDescription(): string {
        const name = this.template.name;

        if (this.template.composeFromRepo()) {
            return 'Deploy the Docker Compose file in your repository to a VPS you rent: how ServerOS runs it from GitHub, gives it a domain with HTTPS, and how to run it by hand.';
        }
        if (this.template.isApp()) {
            return `Deploy your ${name} app to a VPS you rent: the Dockerfile it needs, the settings, and how to run it with ServerOS from GitHub or by hand with Docker.`;
        }

        return `Run ${name} on a VPS you rent: the Docker Compose file, the settings it needs, and how to set it up in one click with ServerOS or by hand.`;
    }

    private intro(): string {
        const name = this.template.name;
        const rest = rtrim(this.template.description, '.');

        if (this.template.isApp()) {
            return `${rest}. Any Linux server with Docker can run it: a VPS from Hetzner, DigitalOcean, OVH or anyone else, or a computer under your desk. Your code stays in your repository, the server stays on your account, and the app keeps running whatever happens to ServerOS.`;
        }
        if (this.isGame()) {
            return `${rest}. A rented server keeps the world online when your own computer is off, with nobody's PC paying for it in lag. It runs in Docker on any Linux server, and stays yours: your provider, your bill, your saves.`;
        }

        return `${name} runs in Docker on any Linux server: a VPS from Hetzner, DigitalOcean, OVH or anyone else, or a computer under your desk. Your data stays on that server, on your account.`;
    }

    private settings(): Pair[] {
        return this.template.env.map((field): Pair => {
            const fallback = String(field.default ?? '');
            let about: string;
            if (RANDOM_DEFAULT.test(fallback)) about = 'A random value is made for you.';
            else if (fallback === '{url}') about = "The address it's reached at, from the domain you add.";
            else if (fallback === '{host}') about = "The address it's reached at without https://, from the domain you add.";
            else if (fallback !== '') about = `Starts as ${fallback}.`;
            else if (field.required) about = 'Required.';
            else about = 'Optional.';
            if (filled(field.hint ?? null)) {
                about += ' ' + field.hint;
            }

            return [field.label, about];
        });
    }

    private steps(): Pair[] {
        const name = this.template.name;
        const connect: Pair = [
            'Connect your server',
            'Install the ServerOS daemon with one command from the panel. It connects out to ServerOS, so there are no ports to open, and it finds what the server already runs.',
        ];
        const domain: Pair = [
            'Add a domain',
            "Type the domain you want. ServerOS shows the DNS record to add and sets up HTTPS with Let's Encrypt once it points at the machine.",
        ];

        if (this.template.isApp()) {
            return [
                connect,
                [
                    'Deploy from GitHub',
                    this.template.composeFromRepo()
                        ? "Open the machine, press Deploy service and choose Custom. Paste your repository's link. ServerOS reads the latest commit, finds the Compose file and the port it publishes."
                        : `Open the machine, press Deploy service and choose Custom. Paste your repository's link. ServerOS reads the latest commit and works out it's ${name}.`,
                ],
                ['Check the settings', this.settingsSentence()],
                domain,
                [
                    'Deploy',
                    'ServerOS builds it, starts it and checks it answers before sending traffic to it. Turn on deploy on push and every push to your branch goes live the same way.',
                ],
            ];
        }

        const steps: Pair[] = [connect, [`Pick ${name}`, `Open the machine, press Deploy service and search for ${name}.`], ['Check the settings', this.settingsSentence()]];
        if (this.template.web) {
            steps.push(domain);
        }
        steps.push([
            'Deploy',
            this.isGame()
                ? "Press Deploy and follow it on the machine's Deployments tab. The server shows up with its CPU and memory, and you can restart it, read its logs and back up its world from the panel."
                : `Press Deploy and follow it on the machine's Deployments tab. ${name} shows up with the machine's other services, with its logs, its CPU and memory, and backups.`,
        ]);

        return steps;
    }

    private settingsSentence(): string {
        // array_column skips rows without the column.
        const labels = this.template.env.filter((field) => field.label !== undefined && field.label !== null).map((field) => field.label);
        const secret = this.template.env.filter((field) => RANDOM_DEFAULT.test(String(field.default ?? '')));

        if (labels.length === 0) {
            return "There's nothing to fill in. Change the port if something else on the machine already uses it.";
        }

        const list = labels.length > 1 ? labels.slice(0, -1).join(', ') + ' and ' + labels[labels.length - 1] : labels[0];
        let sentence = `The dialog asks for ${list}.`;
        if (secret.length > 0) {
            sentence += ' Passwords and keys are filled in with random ones. Copy them before you deploy.';
        }

        return sentence;
    }

    private byHand(): string {
        if (this.template.composeFromRepo()) {
            return 'Install Docker, clone your repository on the server, put your settings in a .env file beside the Compose file, and start it with Docker Compose. Publish the web port on 127.0.0.1 and put a reverse proxy like Caddy or nginx in front of it for your domain and HTTPS.';
        }
        if (this.template.isApp()) {
            return 'Add this Dockerfile to your project, build the image on the server, and run it with your settings in a .env file. It listens on the machine only, so put a reverse proxy like Caddy or nginx in front of it for your domain and HTTPS.';
        }

        let text = 'Install Docker, make a folder with these files, and start it with Docker Compose. The Compose file is the one ServerOS runs, and the .env file fills in what the panel would.';
        if (this.template.web && this.isPrivate()) {
            text += ' It listens on the machine only, so put a reverse proxy like Caddy or nginx in front of it for your domain and HTTPS.';
        } else if (this.isGame()) {
            text += " Open its ports in your firewall, and in your provider's firewall if it has one.";
        }

        return text;
    }

    private isPrivate(): boolean {
        const mappings = [...this.portsBlock().matchAll(/^\s*-\s*"?([^"\s]+)"?\s*$/gm)].map((m) => m[1]);
        if (mappings.length === 0) {
            return true;
        }

        for (const mapping of mappings) {
            if (!mapping.startsWith('127.0.0.1:') && !mapping.startsWith('${DOCKER_BRIDGE}:')) {
                return false;
            }
        }

        return true;
    }

    private portsBlock(): string {
        return [...this.compose().matchAll(/^(\s*)ports:\s*\n((?:\1\s+-.*\n?)+)/gm)].map((m) => m[2]).join('\n');
    }

    private files(): Pair[] {
        const files: Pair[] = [];
        for (const [path, contents] of Object.entries(this.template.files)) {
            files.push([path === '.serveros/Dockerfile' ? 'Dockerfile' : path, rtrim(contents) + '\n']);
        }
        files.push(['.env', this.dotEnv()]);

        return files;
    }

    private dotEnv(): string {
        const lines: string[] = [];
        const keys: string[] = [];
        for (const field of this.template.env) {
            keys.push(field.key);
            const fallback = String(field.default ?? '');
            let m: RegExpExecArray | null;
            if (field.accept) {
                lines.push('# ' + field.label + ': TRUE once you have');
                lines.push(`${field.key}=`);
            } else if ((m = /^\{random:(\d+)\}$/.exec(fallback)) !== null) {
                const bytes = Math.ceil(Number.parseInt(m[1], 10) / 2);
                lines.push(`# Make one: openssl rand -hex ${bytes}`);
                lines.push(`${field.key}=`);
            } else if ((m = /^\{base64:(\d+)\}$/.exec(fallback)) !== null) {
                lines.push(`# Make one: echo "base64:$(openssl rand -base64 ${m[1]})"`);
                lines.push(`${field.key}=`);
            } else if (fallback === '{url}') {
                lines.push(`${field.key}=https://${this.template.slug}.example.com`);
            } else if (fallback === '{host}') {
                lines.push(`${field.key}=${this.template.slug}.example.com`);
            } else {
                if (fallback === '') {
                    lines.push('# ' + rtrim(field.label + (filled(field.hint ?? null) ? ': ' + field.hint : ''), '.'));
                }
                lines.push(`${field.key}=${fallback}`);
            }
        }

        const used = this.composeVariables();
        if (used.includes('PORT') || this.template.isApp()) {
            lines.push(`PORT=${this.template.port}`);
        }
        if (used.includes('DOCKER_BRIDGE')) {
            lines.push("# Docker's bridge address: ip -4 addr show docker0");
            lines.push('DOCKER_BRIDGE=' + BRIDGE);
        }
        const known = new Set([...keys, 'PORT', 'DOCKER_BRIDGE']);
        for (const key of used) {
            if (!known.has(key)) lines.push(`${key}=`);
        }

        return lines.join('\n') + '\n';
    }

    private composeVariables(): string[] {
        if (this.template.isApp()) {
            return [];
        }

        const names: string[] = [];
        for (const match of Object.values(this.template.files).join('\n').matchAll(/\$\{([A-Z0-9_]+)(:?-[^}]*)?\}/g)) {
            if ((match[2] ?? '') === '') {
                names.push(match[1]);
            }
        }

        return [...new Set(names)];
    }

    private commands(): string {
        const slug = this.template.slug;
        const port = this.template.port;

        if (this.template.composeFromRepo()) {
            return (
                [
                    "# Docker first, if the server hasn't got it",
                    'curl -fsSL https://get.docker.com | sudo sh',
                    '',
                    'git clone https://github.com/you/app.git && cd app',
                    '# Your settings in .env, then',
                    'docker compose up -d --build',
                    'docker compose logs -f',
                    '',
                    '# HTTPS on your domain, with Caddy',
                    `caddy reverse-proxy --from app.example.com --to 127.0.0.1:${port}`,
                ].join('\n') + '\n'
            );
        }
        if (this.template.isApp()) {
            return (
                [
                    '# In your project, with the Dockerfile and .env beside your code',
                    `docker build -t ${slug}-app .`,
                    `docker run -d --name ${slug}-app --restart unless-stopped \\`,
                    `  --env-file .env -p 127.0.0.1:${port}:${port} ${slug}-app`,
                    '',
                    '# HTTPS on your domain, with Caddy',
                    `caddy reverse-proxy --from app.example.com --to 127.0.0.1:${port}`,
                ].join('\n') + '\n'
            );
        }

        const lines = [
            "# Docker first, if the server hasn't got it",
            'curl -fsSL https://get.docker.com | sudo sh',
            '',
            `mkdir ${slug} && cd ${slug}`,
            '# Save the files above here, then',
            'docker compose up -d',
            'docker compose logs -f',
        ];
        if (this.template.web && this.isPrivate()) {
            lines.push('');
            lines.push('# HTTPS on your domain, with Caddy');
            lines.push(`caddy reverse-proxy --from ${slug}.example.com --to 127.0.0.1:${port}`);
        }

        return lines.join('\n') + '\n';
    }

    private faq(): Pair[] {
        const name = this.template.name;
        const faq: Pair[] = [];

        if (!this.template.isApp()) {
            faq.push([`What port does ${name} use?`, this.portAnswer()]);
        }

        const volumes = this.volumes();
        if (volumes.length > 0) {
            const list = volumes.map((v) => '`' + v + '`').join(', ');
            faq.push([
                `Where does ${name} keep its data?`,
                'In Docker volumes (' +
                    list +
                    '), so it survives restarts, updates and the container being recreated. `docker volume ls` lists them. Removing the stack with `docker compose down -v` deletes them, so leave out `-v`.',
            ]);
        }

        if (this.template.composeFromRepo()) {
            faq.push([
                'Do my containers get the settings?',
                "Settings you add in the deploy dialog fill in ${NAME} in the Compose file, the same as a .env file beside it. Pass them on under a service's environment, like `DATABASE_URL: ${DATABASE_URL}`.",
            ]);
        }
        if (this.template.composeFromRepo()) {
            faq.push([
                'How do I update it?',
                'Push to your repository. With deploy on push turned on, ServerOS fetches the new commit and runs docker compose up again, which recreates the containers that changed, so they restart briefly. By hand, run `git pull` then `docker compose up -d --build`.',
            ]);
        } else if (this.template.isApp()) {
            faq.push([
                'How do I update it?',
                'Push to your repository. With deploy on push turned on, ServerOS builds the new commit, checks it answers and only then switches traffic to it, so a broken build never goes live. By hand, pull your code, build the image again and recreate the container.',
            ]);
        } else {
            faq.push([
                `How do I update ${name}?`,
                "Run `docker compose pull` then `docker compose up -d` in its folder. If the image is pinned to a version in the Compose file, change the tag first. ServerOS takes a snapshot of a service's data before each deploy, so an update that goes wrong can be undone.",
            ]);
        }

        if (volumes.length > 0) {
            faq.push([
                `How do I back up ${name}?`,
                'Copy its volumes somewhere other than the server, on a schedule. ServerOS Backups do that for every service it runs: daily or weekly, to an S3 bucket or another of your machines, with restores from the panel.',
            ]);
        }

        faq.push([
            'Does ServerOS host it for me?',
            'No. It runs on a server you rent from any provider, on your account. ServerOS is the panel: it deploys it, watches it, backs it up and shows its logs, and if you stop using ServerOS it keeps running.',
        ]);

        return faq;
    }

    private portAnswer(): string {
        const port = this.template.port;

        if (this.isGame()) {
            return `It's set up on port ${port}. Players need the game's ports open in your firewall and your provider's.` + (this.template.notes !== null ? ' The notes on this page list them all.' : '');
        }
        if (this.isPrivate()) {
            return this.template.web
                ? `Port ${port}, on the machine only. Visitors reach it through a reverse proxy on your domain with HTTPS, which ServerOS sets up when you add one. You can change the port if something else uses it.`
                : `Port ${port}, on the machine only, so it isn't reachable from the internet. Apps on the same machine connect to it there, and apps in Docker through Docker's bridge address.`;
        }

        return `Port ${port}.`;
    }

    private volumes(): string[] {
        const match = /^volumes:\s*\n((?:[ \t]+.*\n?)+)/m.exec(this.compose());
        if (match === null) {
            return [];
        }

        return [...match[1].matchAll(/^ {2}([A-Za-z0-9_.-]+):/gm)].map((m) => m[1]);
    }
}
