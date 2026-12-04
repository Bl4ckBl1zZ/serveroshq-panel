/**
 * App\Support\Integrations\Teams\TeamsCards: Adaptive Cards (schema 1.4) wrapped the way
 * a Teams workflow webhook takes them. Their only action opens the page in ServerOS:
 * buttons that do something need a Bot Framework bot, which this isn't.
 */
import { DaemonJob } from '@/server/models/DaemonJob';
import type { User } from '@/server/models/User';
import type { ChatAlert } from '../Chat/ChatAlert';
import { asRecord, mbSubstr } from '../php';

export class TeamsCards {
    static readonly VERSION = '1.4';

    static async alert(alert: ChatAlert): Promise<Record<string, unknown>> {
        const facts: { title: string; value: string }[] = [{ title: 'Workspace', value: alert.workspace.name }];
        const machine = asRecord(alert.extra.machine).name ?? null;
        if (typeof machine === 'string') facts.push({ title: 'Machine', value: machine });
        const service = alert.serviceName();
        if (service !== null) facts.push({ title: 'Service', value: service });
        const id = alert.extra.job_id ?? null;
        const job = alert.isDeployNotice() && typeof id === 'string' ? await DaemonJob.query().with('user').find(id) : null;
        if (job instanceof DaemonJob) {
            const commit = String(asRecord(asRecord(job.command).job).commit ?? '');
            if (commit !== '') facts.push({ title: 'Commit', value: commit.slice(0, 7) });
            const user = await job.related<User | null>('user');
            if (job.trigger === 'push') facts.push({ title: 'Started by', value: 'A push' });
            else if (user !== null) facts.push({ title: 'Started by', value: user.name });
        }
        const good = !alert.bad;

        return TeamsCards.card((good ? '✅ ' : '🔴 ') + alert.subject, alert.lines.map(String), facts, good ? 'Good' : 'Attention', [[alert.isDeployNotice() ? 'Open the deploy' : 'Open in ServerOS', alert.url]]);
    }

    static test(workspace: string, url: string): Record<string, unknown> {
        return TeamsCards.card('Test from ServerOS', [`Alerts and deploys for ${workspace} will arrive in this channel.`], [], 'Default', [['Open in ServerOS', url]]);
    }

    static card(title: string, lines: string[], facts: { title: string; value: string }[], color: string, links: [string, string][]): Record<string, unknown> {
        const body: Record<string, unknown>[] = [{ type: 'TextBlock', text: TeamsCards.plain(title), weight: 'Bolder', size: 'Medium', color, wrap: true }];
        for (const line of lines) body.push({ type: 'TextBlock', text: TeamsCards.plain(line), wrap: true, spacing: 'Small' });
        if (facts.length > 0) body.push({ type: 'FactSet', facts: facts.map((f) => ({ title: TeamsCards.plain(f.title), value: TeamsCards.plain(f.value) })) });

        return {
            type: 'message',
            attachments: [
                {
                    contentType: 'application/vnd.microsoft.card.adaptive',
                    contentUrl: null,
                    content: {
                        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
                        type: 'AdaptiveCard',
                        version: TeamsCards.VERSION,
                        msteams: { width: 'Full' },
                        body,
                        actions: links.filter(([, url]) => url.startsWith('https://') || url.startsWith('http://')).map(([label, url]) => ({ type: 'Action.OpenUrl', title: label, url })),
                    },
                },
            ],
        };
    }

    /** Text as it is: Teams reads a little Markdown in a TextBlock, so its marks are escaped. */
    private static plain(text: string): string {
        return mbSubstr(text.replace(/([\\*_~`#[\]])/g, '\\$1'), 0, 2000);
    }
}
