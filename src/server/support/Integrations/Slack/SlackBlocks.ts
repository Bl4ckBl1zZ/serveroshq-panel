/**
 * App\Support\Integrations\Slack\SlackBlocks: Block Kit messages. Alerts and deploy
 * notices are drawn from their SlackMessage every time, so a fix or a button press
 * redraws the whole message the same way. Buttons carry the ChatPost's id.
 */
import { phpJsonEncode } from '@/server/httpClient';
import { Carbon } from '@/server/laravel/carbon';
import { rtrim } from '@/server/laravel/php';
import { rawurlencode } from '@/server/laravel/url';
import type { ChatPost } from '@/server/models/ChatPost';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { SlackMessage } from '@/server/models/SlackMessage';
import type { User } from '@/server/models/User';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { chatActionFrom, type ChatAction } from '../Chat/ChatAction';
import type { ChatAlert } from '../Chat/ChatAlert';
import { asList, asRecord, isInt, mbStrimwidth, mbSubstr, truthy } from '../php';

type Block = Record<string, unknown>;

export interface SlackButtonValue {
    post: number | null;
    commit: string | null;
    i: number | null;
    m: number | null;
    app: string | null;
}

/** json_encode($value, JSON_UNESCAPED_SLASHES). */
function jsonUnescapedSlashes(value: unknown): string {
    return phpJsonEncode(value).replace(/\\\//g, '/');
}

/** strip_tags() for Slack's mrkdwn: drops <...>. */
function stripTags(text: string): string {
    return text.replace(/<[^>]*>?/g, '');
}

function isChatAction(value: string): boolean {
    try {
        chatActionFrom(value);
        return true;
    } catch {
        return false;
    }
}

export class SlackBlocks {
    static readonly PREFIX = 'serveros.';
    static readonly ROLLBACK = 'rollback';
    static readonly DEPLOY = 'deploy';
    static readonly CANCEL = 'cancel';
    static readonly OPEN = 'open';
    static readonly LINK = 'link';

    /** What an alert's message keeps, to draw it. */
    static alertPayload(alert: ChatAlert): Record<string, unknown> {
        return {
            event: alert.event,
            subject: alert.subject,
            lines: alert.lines.map(String),
            url: alert.url,
            open: alert.actionLabel,
            bad: alert.bad,
            actions: alert.actions().map((action: ChatAction) => ({ action, label: alert.label(action) })),
        };
    }

    /** What a deploy notice keeps: the deploy, and the version before it to roll back to. */
    static async deployPayload(alert: ChatAlert): Promise<Record<string, unknown>> {
        const payload: Record<string, unknown> = {
            event: alert.event,
            subject: alert.subject,
            lines: alert.lines.map(String),
            url: alert.url,
            open: 'Open the deploy',
            bad: alert.bad,
            actions: [],
        };
        const id = alert.extra.job_id ?? null;
        const job = typeof id === 'string' ? await DaemonJob.query().with('machine', 'user').find(id) : null;
        if (!(job instanceof DaemonJob) || typeof job.service !== 'string') return payload;

        const command = asRecord(job.command);
        const commit = String(asRecord(command.job).commit ?? '').toLowerCase();
        const machine = await job.related<Machine>('machine');
        const user = await job.related<User | null>('user');
        const extra: Record<string, unknown> = {
            machine: job.machine_id,
            machineName: machine.name,
            app: job.service,
            commit,
            by: user?.name ?? null,
            trigger: job.trigger,
        };
        for (const [key, value] of Object.entries(extra)) if (!(key in payload)) payload[key] = value;
        if (job.state === 'succeeded' && commit !== '') {
            const before = (await AppVersions.for(machine, job.service)).find((v) => v.commit !== commit);
            if (before !== undefined) {
                payload.previous = { commit: before.commit, at: before.job.created_at?.toIso8601String() ?? null };
            }
        }

        return payload;
    }

    /** The message as it should look now. */
    static draw(message: SlackMessage): { text: string; blocks: Block[] } {
        const p = asRecord(message.payload);
        const post = message.chat_post_id;
        const resolved = p.resolved !== null && typeof p.resolved === 'object' ? asRecord(p.resolved) : null;
        const deploy = message.kind === SlackMessage.DEPLOY;
        const subject = String(p.subject ?? '');

        let mark: string;
        if (resolved !== null) mark = ':large_green_circle:';
        else if (deploy) mark = truthy(p.bad ?? false) ? ':red_circle:' : ':large_green_circle:';
        else if (truthy(p.bad ?? true)) mark = ':red_circle:';
        else mark = ':large_green_circle:';

        const lines = asList(p.lines ?? []).map(String);
        let text = mark + ' *' + SlackBlocks.escape(subject) + (resolved !== null ? ' (fixed)' : '') + '*';
        if (lines.length > 0) text += '\n' + lines.map((line) => SlackBlocks.escape(line)).join('\n');
        const blocks: Block[] = [SlackBlocks.section(text)];

        const context: string[] = [];
        if (deploy && typeof p.commit === 'string' && p.commit !== '') {
            const who = p.trigger === 'push' ? ' · from a push' : typeof p.by === 'string' ? ' · by ' + SlackBlocks.escape(p.by) : '';
            context.push('`' + p.commit.slice(0, 7) + '`' + who);
        }
        if (resolved !== null) {
            context.push(
                SlackBlocks.escape((String(resolved.subject ?? 'Fixed') + '. ' + asList(resolved.lines ?? []).map(String).join(' ')).trim()) + ' ' + SlackBlocks.when(String(resolved.at ?? '')),
            );
        }
        for (const note of message.notes ?? []) {
            context.push(SlackBlocks.escape(String(note.text)) + ' ' + SlackBlocks.when(String(note.at)));
        }
        for (const line of context) {
            blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: mbSubstr(line, 0, 3000) }] });
        }

        const buttons: Block[] = [];
        if (resolved === null) {
            for (const action of asList(p.actions ?? [])) {
                if (action !== null && typeof action === 'object' && isChatAction(String(asRecord(action).action ?? ''))) {
                    const a = asRecord(action);
                    buttons.push(SlackBlocks.button(String(a.label), String(a.action), { post }));
                }
            }
        }
        const previous = p.previous !== null && typeof p.previous === 'object' ? asRecord(p.previous) : null;
        if (deploy && previous !== null && !('rolledBack' in p && p.rolledBack !== null) && typeof p.app === 'string') {
            const short = String(previous.commit).slice(0, 7);
            buttons.push(
                SlackBlocks.button('Roll back to ' + short, SlackBlocks.ROLLBACK, { post, commit: String(previous.commit) }, null, {
                    title: 'Roll back ' + mbStrimwidth(p.app, 0, 60, '…') + '?',
                    text:
                        SlackBlocks.escape(p.app + ' on ' + String(p.machineName ?? 'its machine') + ' goes back to ') +
                        '`' +
                        short +
                        '`' +
                        (typeof previous.at === 'string' ? ', deployed ' + Carbon.parse(previous.at).diffForHumans() : '') +
                        '. Its data stays as it is.',
                    confirm: 'Roll back',
                }),
            );
        }
        if (typeof p.url === 'string' && p.url !== '') {
            buttons.push(SlackBlocks.link(String(p.open ?? 'Open in ServerOS'), p.url));
        }
        if (buttons.length > 0) {
            blocks.push({ type: 'actions', block_id: 'serveros-' + post, elements: buttons.slice(0, 5) });
        }

        return { text: mbSubstr((resolved !== null ? 'Fixed: ' : '') + subject, 0, 300), blocks };
    }

    static section(mrkdwn: string): Block {
        return { type: 'section', text: { type: 'mrkdwn', text: mbSubstr(mrkdwn, 0, 3000) } };
    }

    static button(label: string, action: string, value: Record<string, unknown>, style: string | null = null, confirm: { title: string; text: string; confirm: string } | null = null): Block {
        const button: Block = {
            type: 'button',
            text: { type: 'plain_text', text: mbStrimwidth(label, 0, 75, '…') },
            action_id: SlackBlocks.PREFIX + action,
            value: jsonUnescapedSlashes(value),
        };
        if (style !== null) button.style = style;
        if (confirm !== null) {
            button.confirm = {
                title: { type: 'plain_text', text: mbStrimwidth(confirm.title, 0, 100, '…') },
                text: { type: 'mrkdwn', text: mbStrimwidth(confirm.text, 0, 300, '…') },
                confirm: { type: 'plain_text', text: mbStrimwidth(confirm.confirm, 0, 30, '…') },
                deny: { type: 'plain_text', text: 'Cancel' },
            };
        }
        return button;
    }

    /** A button that opens a page; Slack still sends its press, which is only acknowledged. */
    static link(label: string, url: string, action: string = SlackBlocks.OPEN): Block {
        return {
            type: 'button',
            text: { type: 'plain_text', text: mbStrimwidth(label, 0, 75, '…') },
            action_id: SlackBlocks.PREFIX + action,
            url: mbSubstr(url, 0, 3000),
        };
    }

    /** A reply only the person who pressed or typed sees. */
    static ephemeral(mrkdwn: string, buttons: Block[] = [], replace = false): Record<string, unknown> {
        const blocks: Block[] = [SlackBlocks.section(mrkdwn)];
        if (buttons.length > 0) blocks.push({ type: 'actions', elements: buttons });

        return {
            response_type: 'ephemeral',
            replace_original: replace,
            text: mbSubstr(stripTags(mrkdwn), 0, 300),
            blocks,
        };
    }

    /** Text in mrkdwn without Slack reading it as a link, mention or tag. */
    static escape(text: string): string {
        return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    /** The time in each reader's own zone (Slack's date formatting), with a fallback. */
    static when(iso: string): string {
        if (iso === '') return '';
        const at = Carbon.parse(iso);
        return '· <!date^' + at.getTimestamp() + '^{time}|' + at.format('H:i') + ' UTC>';
    }

    static permalink(teamUrl: string | null, channel: string, ts: string): string | null {
        if (teamUrl === null || !teamUrl.startsWith('https://') || ts === '') return null;
        return rtrim(teamUrl, '/') + '/archives/' + rawurlencode(channel) + '/p' + ts.replace(/\./g, '');
    }

    /** What a button's value says. */
    static value(value: unknown): SlackButtonValue {
        let data: Record<string, unknown> = {};
        if (typeof value === 'string') {
            try {
                const decoded = JSON.parse(value) as unknown;
                if (decoded !== null && typeof decoded === 'object') data = asRecord(decoded);
            } catch {
                data = {};
            }
        }

        return {
            post: isInt(data.post) ? data.post : null,
            commit: typeof data.commit === 'string' && /^[0-9a-f]{7,64}$/.test(data.commit) ? data.commit : null,
            i: isInt(data.i) ? data.i : null,
            m: isInt(data.m) ? data.m : null,
            app: typeof data.app === 'string' ? data.app : null,
        };
    }

    static isPost(post: ChatPost): boolean {
        return post.chat === 'slack';
    }
}
