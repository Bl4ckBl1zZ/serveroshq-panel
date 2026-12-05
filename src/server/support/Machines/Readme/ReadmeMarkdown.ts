/**
 * App\Support\Machines\Readme\ReadmeMarkdown: the readme as Markdown, for
 * copying and for the code repository.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { ReadmeFacts, type Facts } from './ReadmeFacts';
import type { Sections } from './ReadmeWords';

interface Chip {
    name: string;
    port: number | null;
    note: string | null;
}

export class ReadmeMarkdown {
    private static readonly HOW: Record<string, string> = {
        system: 'System',
        docker: 'Docker',
        pm2: 'PM2',
        supervisor: 'Supervisor',
        screen: 'screen',
        cron: 'cron',
        manual: 'By hand',
        other: 'Other',
    };

    static render(facts: Facts, words: Sections, at: Carbon | null): string {
        const t = ReadmeFacts.t;
        const machine = facts.machine;
        const lines: string[] = [`# ${machine.name}`, ''];
        lines.push(
            `_${at === null ? t('Written by ServerOS from what’s running now.') : t('Written by ServerOS from what’s running now, :date UTC.', { date: at.utc().format('j M Y H:i') })}_`,
        );
        lines.push('');
        lines.push(ReadmeMarkdown.text(words.intro));
        lines.push('');

        lines.push(`## ${t('How it’s wired')}`);
        lines.push('');
        const wiring = facts.wiring;
        if (wiring.entry !== null) {
            lines.push(`- ${t('Internet')} → ${ReadmeMarkdown.chip(wiring.entry)}`);
            const routed = wiring.apps.filter((a) => a.routed);
            if (routed.length > 0) lines.push(`- ${ReadmeMarkdown.chip(wiring.entry)} → ${routed.map((a) => ReadmeMarkdown.chip(a)).join(', ')}`);
        }
        // collect($wiring['apps'])->keyBy('id'): the last app with an id wins, in its first place.
        const apps = new Map<string, (typeof wiring.apps)[number]>();
        for (const app of wiring.apps) apps.set(app.id, app);
        for (const [id, app] of apps) {
            const deps = wiring.deps.filter((d) => d.from.includes(id));
            if (deps.length > 0) {
                lines.push(
                    `- ${ReadmeMarkdown.chip(app)} → ${deps
                        .map(
                            (d) =>
                                ReadmeMarkdown.chip(d) +
                                (d.machine !== null
                                    ? ` ${d.private ? t('on :machine, over the private network', { machine: d.machine.name }) : t('on :machine', { machine: d.machine.name })}`
                                    : d.external !== undefined
                                      ? ` (${d.external.provider === null ? t('outside your machines') : t(':provider, outside your machines', { provider: d.external.provider })})`
                                      : ''),
                        )
                        .join(', ')}`,
                );
            }
        }
        lines.push('');
        lines.push(ReadmeMarkdown.text(words.wiring));
        lines.push('');

        lines.push(`## ${t('What runs here')}`);
        lines.push('');
        lines.push(`| ${t('Service')} | ${t('What it does')} | ${t('Runs as')} | ${t('Ports')} |`);
        lines.push('| --- | --- | --- | --- |');
        for (const service of facts.services) {
            const how = service.how.startsWith('site:') ? service.how.slice(5) : t(ReadmeMarkdown.HOW[service.how] ?? 'Other');
            lines.push(
                `| ${ReadmeMarkdown.cell(service.name)} | ${ReadmeMarkdown.cell(ReadmeMarkdown.text(words.services[service.id] ?? ''))} | ${how} | ` +
                    `${service.ports.length === 0 ? '' : service.ports.map((p) => `\`:${p}\``).join(' ')} |`,
            );
        }
        lines.push('');

        lines.push(`## ${t('Where data lives')}`);
        lines.push('');
        if (facts.data.length === 0) {
            lines.push(t('ServerOS didn’t find any data on this machine.'));
        } else {
            lines.push(`| ${t('What')} | ${t('Where')} | ${t('Size')} | ${t('Backup')} |`);
            lines.push('| --- | --- | --- | --- |');
            for (const row of facts.data) {
                lines.push(
                    `| ${ReadmeMarkdown.cell(row.what)} | \`${row.where.replaceAll('`', '')}\` | ${row.size === null ? '–' : WorkspaceHealth.bytes(row.size)} | ${ReadmeMarkdown.cell(row.backup)} |`,
                );
            }
        }
        lines.push('');

        lines.push(`## ${t('What’s risky')}`);
        lines.push('');
        if (facts.risks.length === 0) lines.push(t('Nothing that ServerOS can see.'));
        for (const risk of facts.risks) {
            lines.push(`- ${risk.severity === 'urgent' ? `**${t('Urgent')}:** ` : ''}**${risk.title.replace(/\.+$/, '')}.** ${risk.detail}`);
        }
        lines.push('');

        lines.push(`## ${t('Looks good')}`);
        lines.push('');
        for (const good of facts.good) lines.push(`- ${good.text}`);
        if (facts.good.length === 0) lines.push(t('Nothing to show yet.'));

        return `${lines.join('\n')}\n`;
    }

    private static chip(chip: Chip): string {
        return chip.name + (chip.port !== null ? ` \`:${chip.port}\`` : '') + (chip.note === 'static' ? ` (${ReadmeFacts.t('static files')})` : '');
    }

    private static text(text: string): string {
        return text.replace(/!!(.+?)!!/gu, '**$1**');
    }

    private static cell(text: string): string {
        return text.replaceAll('|', '\\|').replaceAll('\n', ' ');
    }
}
