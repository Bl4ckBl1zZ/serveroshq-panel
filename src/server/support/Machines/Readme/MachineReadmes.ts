/**
 * App\Support\Machines\Readme\MachineReadmes: the machine readme on its page.
 * The facts show at once; the words are written in the background
 * (WriteMachineReadme) and kept, written again when the facts change.
 *
 *   MachineReadmes.opensFirst(machine, user); await MachineReadmes.seen(machine, user);
 *   await new MachineReadmes().page(machine, user);
 */
import { Gate } from '@/server/auth/gate';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { WriteMachineReadme } from '@/server/jobs/WriteMachineReadme';
import type { Machine } from '@/server/models/Machine';
import { MachineReadme } from '@/server/models/MachineReadme';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { CodeRepository } from '@/server/support/Code/CodeRepository';
import { WorkspaceExport } from '@/server/support/Code/WorkspaceExport';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { ReadmeFacts, type Facts } from './ReadmeFacts';
import { ReadmeMarkdown } from './ReadmeMarkdown';
import { ReadmeWords, type Sections } from './ReadmeWords';

export class MachineReadmes {
    static readonly phpClass = 'App\\Support\\Machines\\Readme\\MachineReadmes';

    static readonly CHECK_EVERY_SECONDS = 3600;

    static readonly STALE_SECONDS = 180;

    static readonly RECENT_DAYS = 7;

    static readonly WRITES_PER_HOUR = 5;

    constructor(private readonly facts: ReadmeFacts = new ReadmeFacts()) {}

    static async queue(machine: Machine, force = false): Promise<MachineReadme> {
        const readme = await MachineReadme.query().firstOrNew({ machine_id: machine.id });
        await readme.forceFill({ state: MachineReadme.WRITING, requested_at: now() }).save();
        await Cache.put(MachineReadmes.checkKey(machine), true, MachineReadmes.CHECK_EVERY_SECONDS);
        await WriteMachineReadme.dispatch(machine.id, force);

        return readme;
    }

    static async changed(machine: Machine): Promise<void> {
        if (!(await Cache.add(MachineReadmes.checkKey(machine), true, MachineReadmes.CHECK_EVERY_SECONDS))) return;
        const readme = await MachineReadme.query().where('machine_id', machine.id).select('id', 'state', 'generated_at').first();
        if (readme === null || readme.state !== MachineReadme.READY) return;
        await WriteMachineReadme.dispatch(machine.id, false);
    }

    static async opensFirst(machine: Machine, user: User): Promise<boolean> {
        if (machine.created_at == null || machine.created_at.lt(now().subDays(MachineReadmes.RECENT_DAYS))) return false;
        const readme = await machine.related<MachineReadme | null>('readme');

        return readme !== null && !readme.seenBy(user);
    }

    static async seen(machine: Machine, user: User): Promise<void> {
        const readme = await machine.related<MachineReadme | null>('readme');
        if (readme === null || readme.seenBy(user)) return;
        const seen = { ...(readme.seen_by ?? {}) };
        seen[String(user.id)] = now().toIso8601String();
        await readme.forceFill({ seen_by: seen }).save();
    }

    async page(machine: Machine, user: User): Promise<Record<string, unknown>> {
        const facts = await this.facts.build(machine);
        let readme = await machine.readme().first();
        if (readme === null && machine.inventory != null) {
            readme = await MachineReadmes.queue(machine);
        } else if (readme?.state === MachineReadme.READY && readme.facts_hash !== ReadmeWords.hash(facts)) {
            await MachineReadmes.changed(machine);
        }

        const writing =
            readme !== null &&
            readme.state === MachineReadme.WRITING &&
            readme.requested_at != null &&
            readme.requested_at.gt(now().subSeconds(MachineReadmes.STALE_SECONDS));
        let words: Sections | null = null;
        let source: string | null = null;
        let reason: string | null = null;
        if (!writing && machine.inventory != null) {
            const sections = readme?.sections ?? null;
            source = sections === null ? 'panel' : (readme?.source ?? null);
            reason = sections === null ? 'slow' : (readme?.reason ?? null);
            words = MachineReadmes.words(sections, facts);
        }

        const workspace = await machine.related<Workspace>('workspace');
        const repository = CodeRepository.of(workspace);
        const file = `${WorkspaceExport.fileName(machine.name)}.md`;

        return {
            scanned: machine.inventory != null,
            writing,
            generatedAt: readme?.generated_at?.toIso8601String() ?? null,
            source,
            reason,
            facts,
            words,
            markdown: words === null ? null : ReadmeMarkdown.render(facts, words, readme?.generated_at ?? null),
            repository:
                repository === null
                    ? null
                    : {
                          repo: repository.repo,
                          file,
                          connected: (await GitHubApp.enabled()) && (await GitHubApp.connected(workspace, repository.owner)),
                          pullRequest: repository.pullRequest?.url ?? null,
                      },
            canCommit: await Gate.forUser(user).allows('manageMachines', workspace),
            writesLeft: Math.max(0, MachineReadmes.WRITES_PER_HOUR - (await RateLimiter.attempts(MachineReadmes.writeKey(machine)))),
        };
    }

    static words(sections: { intro?: unknown; wiring?: unknown; services?: unknown } | null, facts: Facts): Sections {
        const fallback = ReadmeWords.panel(facts);
        const written = (sections?.services ?? null) as Record<string, unknown> | null;
        const services: Record<string, string> = {};
        for (const service of facts.services) {
            const sentence = written !== null && typeof written === 'object' ? (written[service.id] ?? null) : null;
            services[service.id] = typeof sentence === 'string' && sentence !== '' ? sentence : fallback.services[service.id];
        }

        return {
            intro: typeof sections?.intro === 'string' && sections.intro !== '' ? sections.intro : fallback.intro,
            wiring: typeof sections?.wiring === 'string' && sections.wiring !== '' ? sections.wiring : fallback.wiring,
            services,
        };
    }

    static writeKey(machine: Machine): string {
        return `machine-readme:write:${machine.id}`;
    }

    private static checkKey(machine: Machine): string {
        return `machine-readme:check:${machine.id}`;
    }
}
