/**
 * App\Support\Machines\Readme\ReadmeWords: the readme's words, from the
 * workspace's AI model checked against the facts, or the panel's own.
 *
 * Ported: brief, hash, fallback, clean, panel (and the checks clean() runs), and
 * write(), which asks the model through AiProviders (filled in by workflows-ai).
 */
import { createHash } from 'node:crypto';
import type { Workspace } from '@/server/models/Workspace';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { AiProviders } from '@/server/support/Ai/AiProviders';
import { mbSubstr, prettyJson } from '@/server/support/Ai/php';
import { AssistantAllowance } from '@/server/support/Assistant/AssistantAllowance';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { ReadmeFacts, type Facts, type ReadmeService } from './ReadmeFacts';

export interface Sections {
    intro: string;
    wiring: string;
    services: Record<string, string>;
}

export interface Written {
    sections: Sections;
    source: string;
    model: string | null;
    reason: string | null;
}

interface Known {
    text: string;
    numbers: string[];
    names: string[];
}

/** strtolower(): ASCII only, like PHP 8. */
export function asciiLower(s: string): string {
    return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** array_filter($array, fn ($value) => $value !== null). */
function withoutNulls(entries: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== null));
}

/** An empty list stands for an empty PHP array (`?:` makes it null). */
function orNull<T>(list: T[]): T[] | null {
    return list.length === 0 ? null : list;
}

/** json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE); PHP still escapes U+2028 and U+2029. */
export function phpJsonUnescaped(value: unknown): string {
    return JSON.stringify(value)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

const mbLength = (s: string) => [...s].length;

export class ReadmeWords {
    static readonly phpClass = 'App\\Support\\Machines\\Readme\\ReadmeWords';

    static readonly MAX_INTRO = 900;

    static readonly MAX_WIRING = 500;

    static readonly MAX_SERVICE = 220;

    private static readonly TECH_NAMES = ['next.js', 'node.js', 'nuxt.js', 'vue.js', 'express.js', 'nest.js', 'socket.io', 'asp.net'];

    static brief(facts: Facts): Record<string, unknown> {
        const machine = facts.machine;

        return {
            machine: withoutNulls({
                name: machine.name,
                provider: machine.provider,
                plan: machine.plan,
                city: machine.city,
                country: machine.country,
                os: machine.os,
                environment: machine.environment,
                cloudflare_tunnel: machine.tunnel || null,
            }),
            sites: facts.sites,
            services: facts.services.map((s) =>
                withoutNulls({
                    id: s.id,
                    name: s.name,
                    kind: s.kind,
                    runs_as: s.how,
                    ports: orNull(s.ports),
                    status: s.status === 'running' ? null : s.status,
                    image: s.image,
                    framework: s.framework,
                    repo: s.repo,
                    deploys_on_push_to: s.deploysOnPush ? s.branch : null,
                    domains: orNull(s.domains),
                    project: s.project,
                    serves_files_from: orNull(s.roots),
                }),
            ),
            wiring: {
                takes_web_traffic: facts.wiring.entry === null ? null : facts.wiring.entry.name,
                apps: facts.wiring.apps.map((a) =>
                    withoutNulls({
                        name: a.name,
                        reached_from_internet: a.routed,
                        static_files: a.note === 'static' ? true : null,
                    }),
                ),
                uses: facts.wiring.deps.map((d) =>
                    withoutNulls({
                        name: d.name,
                        on_machine: d.machine?.name ?? null,
                        outside_your_machines: d.external === undefined ? null : (d.external.provider ?? d.external.kind),
                        over_private_network: d.private || null,
                        used_by: d.from.map((id) => facts.wiring.apps.find((a) => a.id === id)?.name ?? id),
                    }),
                ),
            },
            open_to_internet: facts.open,
            data: facts.data.map((row) => ({ what: row.what, where: row.where, backup: row.backup })),
            needs_you: facts.risks.map((risk) => ({ urgent: risk.severity === 'urgent', what: risk.title })),
            looks_good: facts.good.map((good) => good.text),
        };
    }

    static hash(facts: Facts): string {
        const brief = ReadmeWords.brief(facts);
        brief.data = (brief.data as { what: string; where: string }[]).map((row) => [row.what, row.where]);
        brief.needs_you = facts.risks.map((risk) => [risk.id, risk.severity]);
        brief.looks_good = facts.good.map((good) => good.id);

        return createHash('sha256').update(phpJsonUnescaped(brief), 'utf8').digest('hex');
    }

    /** Asks the workspace's model for the words; the panel's own when there's none, it's out of messages or the answer isn't backed by the facts. (Body ported by workflows-ai.) */
    async write(workspace: Workspace, facts: Facts): Promise<Written> {
        const ai = AiProviders.make();
        const model = await ai.forFeature(workspace, AiFeatures.README);
        if (!model.own && model.key === '') {
            return ReadmeWords.fallback(facts, 'no_model');
        }
        if ((await AssistantAllowance.take(workspace)) !== null) {
            return ReadmeWords.fallback(facts, 'quota');
        }

        let answer: Record<string, unknown>;
        let used: string;
        try {
            [answer, used] = await ai.json(model, ReadmeWords.instructions(), ReadmeWords.question(facts), 2000);
        } catch (e) {
            if (e instanceof RuntimeException) return ReadmeWords.fallback(facts, 'error');
            throw e;
        }

        const sections = ReadmeWords.clean(answer, facts);
        if (sections === null) {
            return ReadmeWords.fallback(facts, 'rejected');
        }

        return { sections, source: 'ai', model: mbSubstr(used, 0, 120), reason: null };
    }

    private static instructions(): string {
        return `You write the readme of one server (a machine someone owns and just connected to ServerOS), for the person who runs it. They should read it and think "oh, that's my server". You're given the facts ServerOS found on it as JSON. Use only those facts.

Answer with one JSON object and nothing else:
{
  "intro": "one paragraph, 3 to 5 sentences: what the machine is (provider, plan, city, system), the sites it serves, what takes the web traffic and which apps it hands it to, what they keep their data in (and on which other machine), and, only when needs_you isn't empty, the one thing that needs them most.",
  "wiring": "one or two sentences about how requests flow: what takes them, which apps get them, what those apps use on this machine and what they reach on other machines over the private network.",
  "services": { "<service id>": "one short sentence saying what this service does here, in plain words" }
}

Rules:
- Never mention a service, site, port, path, number, version, repository or machine that isn't in the facts. Don't guess what an app does beyond its name, framework, project, domains and repo.
- Never invent a problem. Mention a risk only from needs_you, in your own words, and wrap that phrase in !!double exclamation marks!!, like "One thing needs you now: !!an openssl bug that's being exploited!!." Leave it out when needs_you is empty.
- Wrap site names and other machines' names in **double asterisks**, like **shop.acme.dev** or **db-1**. Nothing else gets asterisks.
- services has one entry for each service id in the facts, keyed by its exact id, each under 140 characters.
- Write like ServerOS: plain, casual, short sentences, no hype, no marketing words, no em dashes, no lists, no headings.`;
    }

    private static question(facts: Facts): string {
        return 'Facts about the machine (JSON):\n' + prettyJson(ReadmeWords.brief(facts));
    }

    static fallback(facts: Facts, reason: string): Written {
        return { sections: ReadmeWords.panel(facts), source: 'panel', model: null, reason };
    }

    static clean(answer: Record<string, unknown>, facts: Facts): Sections | null {
        const intro0 = answer.intro ?? null;
        const wiring0 = answer.wiring ?? null;
        const services = answer.services ?? null;
        if (typeof intro0 !== 'string' || typeof wiring0 !== 'string' || services === null || typeof services !== 'object') return null;
        const intro = ReadmeWords.tidy(intro0);
        const wiring = ReadmeWords.tidy(wiring0);
        if (intro === '' || mbLength(intro) > ReadmeWords.MAX_INTRO || mbLength(wiring) > ReadmeWords.MAX_WIRING) return null;

        const ids = facts.services.map((s) => s.id);
        const sentences: Record<string, string> = {};
        const entries: [unknown, unknown][] = Array.isArray(services) ? services.map((v, i) => [i, v]) : Object.entries(services as Record<string, unknown>);
        for (const [id, sentence0] of entries) {
            // An integer-like key is an int in PHP, never one of the ids.
            if (typeof id !== 'string' || /^(0|-?[1-9]\d*)$/.test(id) || !ids.includes(id) || typeof sentence0 !== 'string') continue;
            const sentence = ReadmeWords.tidy(sentence0);
            if (sentence !== '' && mbLength(sentence) <= ReadmeWords.MAX_SERVICE) sentences[id] = sentence;
        }

        const known = ReadmeWords.known(facts);
        for (const text of [intro, wiring, ...Object.values(sentences)]) {
            if (!ReadmeWords.backed(text, known, facts.risks.length > 0)) return null;
        }
        for (const sentence of Object.values(sentences)) {
            if (sentence.includes('!!')) return null;
        }
        if (wiring.includes('!!')) return null;

        return { intro, wiring, services: sentences };
    }

    private static tidy(text: string): string {
        text = text
            .replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '')
            .replace(/\s*[\u2014\u2013]\s*/gu, ', ');
        text = text.replace(/\s+/gu, ' ');

        return text.replace(/,\s*([.,])/gu, '$1');
    }

    private static known(facts: Facts): Known {
        const text = asciiLower(phpJsonUnescaped(ReadmeWords.brief(facts)));
        const numbers = text.match(/\d+(?:\.\d+)*/g) ?? [];

        const names: string[] = [facts.machine.name, ...facts.sites];
        for (const service of facts.services) {
            names.push(service.name, ...service.domains);
            if (service.repo !== null) names.push(service.repo);
            if (service.project !== null) names.push(service.project);
        }
        for (const dep of facts.wiring.deps) {
            names.push(dep.name);
            if (dep.machine !== null) names.push(dep.machine.name);
            if (dep.external?.provider) names.push(dep.external.provider);
        }

        return { text, numbers: [...new Set(numbers)], names: [...new Set(names.map(asciiLower))] };
    }

    private static count(haystack: string, needle: string): number {
        return haystack.split(needle).length - 1;
    }

    private static backed(text: string, known: Known, risky: boolean): boolean {
        if (ReadmeWords.count(text, '**') % 2 !== 0 || ReadmeWords.count(text, '!!') % 2 !== 0) return false;
        if (!risky && text.includes('!!')) return false;
        for (const match of text.matchAll(/\*\*(.+?)\*\*/gu)) {
            if (!known.names.includes(asciiLower(match[1].trim()))) return false;
        }
        const plain = asciiLower(text.replaceAll('**', '').replaceAll('!!', ''));

        for (const [number] of plain.matchAll(/(?<![a-z])\d+(?:\.\d+)*/g)) {
            if (!known.numbers.includes(number)) return false;
        }
        for (const [path] of plain.matchAll(/(?<![\w.])\/[a-z0-9._-]+(?:\/[a-z0-9._-]+)*/g)) {
            if (!known.text.includes(path)) return false;
        }
        for (const [domain] of plain.matchAll(/\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b/g)) {
            if (!ReadmeWords.TECH_NAMES.includes(domain) && !known.text.includes(domain)) return false;
        }
        for (const [repo] of plain.matchAll(/\b[a-z0-9-]+\/[a-z0-9._-]+\b/g)) {
            if (!known.text.includes(repo)) return false;
        }

        return true;
    }

    static panel(facts: Facts): Sections {
        const m = facts.machine;
        const t = ReadmeFacts.t;
        const what = [m.provider, m.plan]
            .filter((part): part is string => part !== null && part !== '' && part !== '0')
            .join(' ')
            .trim();
        const sentences: string[] = [];
        if (what !== '' && m.city !== null && m.os !== null) sentences.push(t(':name is a :what in :city running :os.', { name: m.name, what, city: m.city, os: m.os }));
        else if (what !== '' && m.os !== null) sentences.push(t(':name is a :what running :os.', { name: m.name, what, os: m.os }));
        else if (m.os !== null) sentences.push(t(':name runs :os.', { name: m.name, os: m.os }));
        else sentences.push(t('This is :name.', { name: m.name }));

        const sites = facts.sites.slice(0, 4).map((site) => `**${site}**`);
        if (facts.sites.length === 1) {
            sentences.push(t('It serves one site, :site.', { site: sites[0] }));
        } else if (sites.length > 0) {
            sentences.push(
                facts.sites.length > 4
                    ? t('It serves :count sites, like :sites.', { count: facts.sites.length, sites: ReadmeFacts.list(sites) })
                    : t('It serves :count sites, :sites.', { count: facts.sites.length, sites: ReadmeFacts.list(sites) }),
            );
        }
        const entry = facts.wiring.entry;
        const routed = facts.wiring.apps.filter((a) => a.routed);
        if (entry !== null) {
            sentences.push(
                routed.length === 0
                    ? t(':entry takes the web traffic.', { entry: entry.name })
                    : t(':entry takes the web traffic and hands it to :apps.', { entry: entry.name, apps: ReadmeFacts.list(routed.map((a) => a.name)) }),
            );
        }
        const remote = facts.wiring.deps.filter((d) => d.machine !== null);
        if (remote.length > 0) {
            sentences.push(
                t('It reaches :what.', {
                    what: ReadmeFacts.list(remote.slice(0, 3).map((d) => t(':name on :machine', { name: d.name, machine: `**${d.machine?.name ?? ''}**` }))),
                }),
            );
        }
        const urgent = facts.risks.find((risk) => risk.severity === 'urgent') ?? facts.risks[0] ?? null;
        if (urgent !== null) {
            const title = urgent.title === '' ? '' : urgent.title[0].replace(/[A-Z]/, (c) => c.toLowerCase()) + urgent.title.slice(1);
            sentences.push(t('One thing needs you now: :risk.', { risk: `!!${title.replace(/\.+$/, '')}!!` }));
        }

        const wiring: string[] = [];
        if (entry !== null) {
            wiring.push(
                routed.length === 0
                    ? t('Requests come in through :entry.', { entry: entry.name })
                    : t('Requests come in through :entry, which passes them to :apps.', { entry: entry.name, apps: ReadmeFacts.list(routed.map((a) => a.name)) }),
            );
        }
        const local = facts.wiring.deps.filter((d) => d.machine === null && d.external === undefined);
        if (local.length > 0) wiring.push(t('On this machine they use :deps.', { deps: ReadmeFacts.list(local.map((d) => d.name)) }));
        if (remote.length > 0) {
            const everyPrivate = remote.every((d) => d.private);
            const list = ReadmeFacts.list(remote.map((d) => t(':name on :machine', { name: d.name, machine: d.machine?.name ?? '' })));
            wiring.push(everyPrivate ? t('They reach :list over the private network.', { list }) : t('They reach :list.', { list }));
        }
        const outside = facts.wiring.deps.filter((d) => d.external !== undefined);
        if (outside.length > 0) wiring.push(t('Outside your machines they use :deps.', { deps: ReadmeFacts.list(outside.map((d) => d.name)) }));
        if (facts.open !== null && facts.open.length > 0) wiring.push(t('Open to the internet: :ports.', { ports: ReadmeFacts.list(facts.open.map(String)) }));
        if (wiring.length === 0) wiring.push(t('Nothing on :name takes web traffic that ServerOS can see.', { name: m.name }));

        const services: Record<string, string> = {};
        for (const service of facts.services) services[service.id] = ReadmeWords.describe(service, facts);

        return { intro: sentences.join(' '), wiring: wiring.join(' '), services };
    }

    private static describe(service: ReadmeService, facts: Facts): string {
        const t = ReadmeFacts.t;
        const ports = service.ports.map(String);
        const entry = facts.wiring.entry?.id ?? null;
        if (service.id === entry) {
            if (ports.length === 0) return t('Takes the web traffic and passes it to the right app.');
            return ports.length === 1
                ? t('Takes requests on port :ports and passes them to the right app.', { ports: ports[0] })
                : t('Takes requests on ports :ports and passes them to the right app.', { ports: ReadmeFacts.list(ports) });
        }
        if (service.kind === 'site') return t(':site, plain files in :root.', { site: service.name, root: service.roots[0] ?? '' });
        const parts: string[] = [];
        if (service.app !== null) {
            parts.push(service.domains.length > 0 ? t('Serves :domains.', { domains: ReadmeFacts.list(service.domains) }) : t('An app ServerOS deployed.'));
            if (service.repo !== null) {
                parts.push(
                    service.deploysOnPush
                        ? t('A push to :branch on :repo deploys a new version.', { branch: service.branch ?? '', repo: service.repo })
                        : t('Deployed from :repo.', { repo: service.repo }),
                );
            }

            return parts.join(' ');
        }

        switch (service.kind) {
            case 'database':
                return service.project !== null ? t('The :project database.', { project: service.project }) : t('A database.');
            case 'cache':
                return service.project !== null ? t('The :project cache.', { project: service.project }) : t('A cache.');
            case 'storage':
                return service.project !== null ? t('File storage for :project.', { project: service.project }) : t('File storage.');
            case 'proxy':
            case 'web_server':
                return t('A web server.');
            case 'runtime':
                return t('A language runtime.');
            case 'game_server':
                return t('A game server.');
            default:
                return service.image !== null ? t('A container from :image.', { image: service.image }) : service.how === 'system' ? t('A system service.') : t('Runs here.');
        }
    }
}
