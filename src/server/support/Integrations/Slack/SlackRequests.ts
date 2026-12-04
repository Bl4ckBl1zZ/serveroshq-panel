/**
 * App\Support\Integrations\Slack\SlackRequests: what a button press or a /serveros
 * command does, after Slack has had its answer (it wants one within three seconds): it
 * works out which workspace and member it's for, checks they may, does it as them, and
 * says how it went by redrawing the message or answering only them.
 */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { Str } from '@/server/laravel/str';
import { ToolError } from '@/server/mcp/ToolError';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { RefResolver } from '@/server/mcp/tools/Deploy/RefResolver';
import { ChatPost } from '@/server/models/ChatPost';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { Machine } from '@/server/models/Machine';
import { SlackMessage } from '@/server/models/SlackMessage';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { runTerminatingCallbacks } from '@/server/queue/Bus';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { chatActionFrom, ChatAction } from '../Chat/ChatAction';
import { ChatCommands } from '../Chat/ChatCommands';
import { asRecord } from '../php';
import { SlackApp } from './SlackApp';
import { SlackBlocks, type SlackButtonValue } from './SlackBlocks';
import { SlackChat, slackChannel } from './SlackChat';
import { SlackClient } from './SlackClient';
import { SlackPeople } from './SlackPeople';

const PER_MINUTE = 30;

function tryAction(value: string): ChatAction | null {
    try {
        return chatActionFrom(value);
    } catch {
        return null;
    }
}

export class SlackRequests {
    static readonly KEY = 'App\\Support\\Integrations\\Slack\\SlackRequests';

    constructor(
        private readonly commands: ChatCommands = ChatCommands.make(),
        private readonly versions: AppVersions = AppVersions.make(),
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly refs: RefResolver = RefResolver.make(),
        private readonly chat: SlackChat = SlackChat.make(),
    ) {}

    static make(): SlackRequests {
        return app.make<SlackRequests>(SlackRequests.KEY, () => new SlackRequests());
    }

    /** A block_actions payload. */
    async interaction(payload: Record<string, unknown>): Promise<void> {
        const url = String(payload.response_url ?? '');
        const team = String(asRecord(payload.team).id ?? asRecord(payload.user).team_id ?? '');
        const slackUser = String(asRecord(payload.user).id ?? '');
        const name = SlackRequests.name(payload.user ?? null);
        const actions = payload.actions;
        const action = Array.isArray(actions) ? actions[0] : actions !== null && typeof actions === 'object' ? asRecord(actions)['0'] : undefined;
        if (action === null || typeof action !== 'object' || slackUser === '' || !String(asRecord(action).action_id ?? '').startsWith(SlackBlocks.PREFIX)) return;
        const id = Str.after(String(asRecord(action).action_id), SlackBlocks.PREFIX);
        const value = SlackBlocks.value(asRecord(action).value ?? null);
        if (id === SlackBlocks.OPEN || id === SlackBlocks.LINK) return;
        if (!(await this.slowDown(slackUser, url))) return;

        if (id === SlackBlocks.CANCEL) {
            await SlackClient.respond(url, SlackBlocks.ephemeral('Okay, nothing was deployed.', [], true));
            return;
        }
        if (id === SlackBlocks.DEPLOY) {
            await this.deploy(team, slackUser, name, value, url);
            return;
        }

        const post = value.post === null ? null : await ChatPost.query().find(value.post);
        const integration = post !== null && SlackBlocks.isPost(post) && post.integration_id !== null ? await Integration.query().find(post.integration_id) : null;
        if (post === null || !(integration instanceof Integration) || !SlackRequests.sameTeam(integration, team)) {
            await SlackClient.respond(url, SlackBlocks.ephemeral('This message isn’t from a ServerOS workspace connected to this Slack any more.'));
            return;
        }
        const user = await this.who(integration, slackUser, name, url);
        if (user === null) return;
        const workspace = await integration.related<Workspace>('workspace');
        if (!(await ChatCommands.allowed(workspace, user))) {
            await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(ChatCommands.refusal(workspace, user))));
            return;
        }
        const message = await SlackMessage.query().where('chat_post_id', post.id).with('integration').first();

        if (id === SlackBlocks.ROLLBACK) {
            await this.rollback(workspace, user, message, value.commit, url);
            return;
        }
        const pressed = tryAction(id);
        if (pressed === null) return;

        const since = now().subSecond();
        const reply = await this.commands.press(pressed, post, user, SlackChat.CHAT, async (result: string) => {
            if (message === null) {
                await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(result)));
                return;
            }
            await message.refresh();
            message.note(result);
            await message.save();
            await this.chat.redraw(message);
        });
        if (message === null) {
            await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(reply)));
        } else {
            message.note(user.name + ': ' + reply);
            if (pressed === ChatAction.Restart) {
                const job = await DaemonJob.query()
                    .where('machine_id', post.contextInt('machine'))
                    .where('kind', 'service_action')
                    .where('user_id', user.id)
                    .where('created_at', '>=', since)
                    .latest('created_at')
                    .value<string>('id');
                message.job_id = job ?? message.job_id;
            }
            await message.save();
            await this.chat.redraw(message);
        }
        // Slack has had its answer already, so what press() left for later (a check's result) runs now.
        await runTerminatingCallbacks();
    }

    /** A /serveros command (form fields as Slack sends them). */
    async command(fields: Record<string, unknown>): Promise<void> {
        const url = String(fields.response_url ?? '');
        const slackUser = String(fields.user_id ?? '');
        if (slackUser === '' || !(await this.slowDown(slackUser, url))) return;
        const [integration, text, problem] = await this.account(String(fields.team_id ?? ''), String(fields.channel_id ?? ''), String(fields.text ?? '').trim());
        if (integration === null) {
            await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(String(problem ?? ''))));
            return;
        }
        const verb = Str.before(text + ' ', ' ').toLowerCase();
        let rest = Str.after(text, ' ').trim();
        rest = rest === text ? '' : rest;
        if (verb === '' || verb === 'help') {
            await SlackClient.respond(url, SlackRequests.help());
            return;
        }
        const user = await this.who(integration, slackUser, typeof fields.user_name === 'string' ? fields.user_name : null, url);
        if (user === null) return;
        const workspace = await integration.related<Workspace>('workspace');

        switch (verb) {
            case 'status':
                await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(await this.commands.status(workspace))));
                break;
            case 'machine':
                await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(await this.commands.machine(workspace, rest))));
                break;
            case 'deploy':
                await this.offerDeploy(integration, user, rest, url);
                break;
            default:
                await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(`There’s no “${verb}” command. `) + SlackRequests.helpText()));
        }
    }

    static help(): Record<string, unknown> {
        return SlackBlocks.ephemeral(SlackRequests.helpText());
    }

    static helpText(): string {
        return [
            '*' + SlackApp.COMMAND + '* answers only you:',
            '• `' + SlackApp.COMMAND + ' status`: machines, services and monitors that are down',
            '• `' + SlackApp.COMMAND + ' machine <name>`: how one machine is doing',
            '• `' + SlackApp.COMMAND + ' deploy <app>`: deploy an app’s latest code once you confirm (add `on <machine>` when it runs on several)',
            'Buttons and commands run as your ServerOS account, and changes need a role that can manage machines. The first time, ServerOS links your Slack account by its email, or sends you a link to sign in and link it.',
        ].join('\n');
    }

    private async offerDeploy(integration: Integration, user: User, rest: string, url: string): Promise<void> {
        const workspace = await integration.related<Workspace>('workspace');
        if (!(await ChatCommands.allowed(workspace, user))) {
            await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(ChatCommands.refusal(workspace, user))));
            return;
        }
        const say = (text: string) => SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(text)));
        const m = /^(\S+)(?:\s+on\s+(\S+))?$/i.exec(rest);
        if (m === null) {
            await say('Say which app: ' + SlackApp.COMMAND + ' deploy <app>, or ' + SlackApp.COMMAND + ' deploy <app> on <machine>.');
            return;
        }
        const appName = m[1];
        const on = m[2] !== undefined ? m[2].toLowerCase() : null;
        const found = (await this.appsCalled(workspace, appName)).filter((f) => on === null || f.machine.name.toLowerCase() === on);
        if (found.length === 0) {
            await say(on === null ? `No app called ${appName} was deployed from code in ${workspace.name}.` : `No app called ${appName} was deployed from code on ${m[2]}.`);
            return;
        }
        if (found.length > 1) {
            await say(`${appName} runs on ` + found.map((f) => f.machine.name).join(', ') + '. Say which: ' + SlackApp.COMMAND + ` deploy ${appName} on ` + found[0].machine.name + '.');
            return;
        }
        const { machine, last } = found[0];
        const job = asRecord(asRecord(last.command).job);
        const repo = String(job.repo ?? '');
        if (Deploys.fromUpload(repo)) {
            await say(`${appName}’s code was uploaded as a .zip, so there’s nothing to fetch a new version from. Upload the new version on its page in ServerOS.`);
            return;
        }
        const branch = asRecord(asRecord(machine.app_settings)[appName]).push_branch ?? null;
        let resolved: { commit: string; ref: string | null };
        try {
            resolved = await this.refs.resolve(repo, typeof branch === 'string' && branch !== '' ? branch : null, workspace);
        } catch (e) {
            if (!(e instanceof ToolError)) throw e;
            await say(e.message);
            return;
        }
        const live = String(job.commit ?? '').toLowerCase();
        const where = resolved.ref !== null ? ` (the latest on ${resolved.ref})` : '';
        if (resolved.commit === live) {
            await say(`${appName} on ${machine.name} is already running ` + live.slice(0, 7) + `${where}.`);
            return;
        }

        await SlackClient.respond(
            url,
            SlackBlocks.ephemeral(
                '*' +
                    SlackBlocks.escape(`Deploy ${appName} on ${machine.name}?`) +
                    '*' +
                    '\n' +
                    '`' +
                    live.slice(0, 7) +
                    '` → `' +
                    resolved.commit.slice(0, 7) +
                    '`' +
                    SlackBlocks.escape(where) +
                    '. The new version starts beside the live one and takes over once it’s healthy.',
                [
                    SlackBlocks.button('Deploy ' + resolved.commit.slice(0, 7), SlackBlocks.DEPLOY, { i: integration.id, m: machine.id, app: appName, commit: resolved.commit }, 'primary'),
                    SlackBlocks.button('Cancel', SlackBlocks.CANCEL, { i: integration.id }),
                ],
            ),
        );
    }

    private async deploy(team: string, slackUser: string, name: string | null, value: SlackButtonValue, url: string): Promise<void> {
        const integration = value.i === null ? null : await Integration.query().where('provider', 'slack').find(value.i);
        if (!(integration instanceof Integration) || !SlackRequests.sameTeam(integration, team) || value.m === null || value.app === null || value.commit === null) {
            await SlackClient.respond(url, SlackBlocks.ephemeral('This isn’t from a ServerOS workspace connected to this Slack any more.', [], true));
            return;
        }
        const user = await this.who(integration, slackUser, name, url);
        if (user === null) return;
        const workspace = await integration.related<Workspace>('workspace');
        const say = (text: string) => SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape(text), [], true));
        if (!(await ChatCommands.allowed(workspace, user))) {
            await say(ChatCommands.refusal(workspace, user));
            return;
        }
        const machine = await workspace.machines().find(value.m);
        const last = machine instanceof Machine ? await AppVersionController.lastDeployOf(machine, value.app) : null;
        if (!(machine instanceof Machine) || last === null) {
            await say(`${value.app} isn’t on that machine any more.`);
            return;
        }
        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) {
            await say(reason);
            return;
        }
        let job: DaemonJob;
        try {
            job = await AuditContext.within({ via: SlackChat.CHAT, client: 'Slack' }, () => this.queue.deploy(machine, user, { ...asRecord(asRecord(last.command).job), commit: value.commit }));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await say(e.message);
            return;
        }

        await SlackClient.respond(
            url,
            SlackBlocks.ephemeral(
                SlackBlocks.escape(`${user.name} is deploying ${value.app} on ${machine.name}: `) +
                    '`' +
                    value.commit.slice(0, 7) +
                    '`.' +
                    (slackChannel(integration, 'deploys') !== null ? ' The deploys channel hears when it’s done.' : ''),
                [SlackBlocks.link('Open the deploy', workspace.url(`/machines/${machine.id}?job=${job.id}`))],
                true,
            ),
        );
    }

    private async rollback(workspace: Workspace, user: User, message: SlackMessage | null, commit: string | null, url: string): Promise<void> {
        const machine = message === null ? null : await workspace.machines().find(Math.trunc(Number(message.input('machine'))) || 0);
        const appName = message?.input('app') ?? null;
        const before = message === null ? null : (asRecord(asRecord(message.payload).previous).commit ?? null);
        if (message === null || !(machine instanceof Machine) || appName === null || commit === null || before !== commit) {
            await SlackClient.respond(url, SlackBlocks.ephemeral('That version isn’t one this message can roll back to.'));
            return;
        }
        let job: DaemonJob;
        try {
            job = await AuditContext.within({ via: SlackChat.CHAT, client: 'Slack' }, () => this.versions.rollback(machine, user, appName, commit, false));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await SlackClient.respond(url, SlackBlocks.ephemeral(SlackBlocks.escape('Can’t roll back: ' + e.message)));
            return;
        }
        message.note(`${user.name} is rolling back to ` + commit.slice(0, 7) + '.');
        message.job_id = job.id;
        await message.save();
        await this.chat.redraw(message);
    }

    /** The member the Slack user acts as, or null after telling them how to link. */
    private async who(integration: Integration, slackUser: string, name: string | null, url: string): Promise<User | null> {
        const user = await SlackPeople.member(integration, slackUser, name);
        if (user !== null) return user;
        const workspace = await integration.related<Workspace>('workspace');
        await SlackClient.respond(
            url,
            SlackBlocks.ephemeral(
                SlackBlocks.escape(`Link your Slack account to your ServerOS account in ${workspace.name} first, so what you do here runs as you. The link works once, for ` + SlackPeople.LINK_MINUTES + ' minutes.'),
                [SlackBlocks.link('Link my account', await SlackPeople.linkUrl(integration, slackUser, name), SlackBlocks.LINK)],
            ),
        );

        return null;
    }

    /**
     * The connected account a command is for. Several ServerOS workspaces can share a
     * Slack: the command can start with the workspace, or it's the one whose channel it
     * was typed in.
     */
    private async account(team: string, channel: string, text: string): Promise<[Integration | null, string, string | null]> {
        // where('meta->team_id', $team): read in JS, the same accounts in the same order.
        const connected = await Integration.query().where('provider', 'slack').where('status', Integration.CONNECTED).with('workspace').orderBy('id').get();
        const accounts = connected.filter((i) => (i.meta?.team_id ?? null) === team);
        if (team === '' || accounts.length === 0) return [null, text, 'This Slack isn’t connected to a ServerOS workspace.'];

        const first = Str.before(text + ' ', ' ').toLowerCase();
        for (const i of accounts) {
            if ((await i.related<Workspace>('workspace')).slug === first) {
                const after = Str.after(text, ' ').trim();
                return [i, after === text ? '' : after, null];
            }
        }
        if (accounts.length === 1) return [accounts[0], text, null];
        const here = accounts.filter((i) => [slackChannel(i, 'alerts')?.id ?? null, slackChannel(i, 'deploys')?.id ?? null].filter((v) => v !== null && v !== '').includes(channel));
        if (here.length === 1) return [here[0], text, null];
        const slugs: string[] = [];
        for (const i of accounts) {
            const slug = (await i.related<Workspace>('workspace')).slug;
            if (!slugs.includes(slug)) slugs.push(slug);
        }

        return [null, text, 'Several ServerOS workspaces use this Slack: ' + slugs.join(', ') + '. Start with the one you mean, like ' + SlackApp.COMMAND + ' ' + slugs[0] + ' status.'];
    }

    private async appsCalled(workspace: Workspace, appName: string): Promise<{ machine: Machine; last: DaemonJob }[]> {
        const out: { machine: Machine; last: DaemonJob }[] = [];
        for (const machine of await workspace.machines().whereNotNull('uid').orderBy('name').get()) {
            const last = await AppVersionController.lastDeployOf(machine, appName);
            if (last !== null) out.push({ machine, last });
        }
        return out;
    }

    private static sameTeam(integration: Integration, team: string): boolean {
        return integration.provider === 'slack' && team !== '' && (integration.meta?.team_id ?? null) === team;
    }

    private static name(user: unknown): string | null {
        if (user === null || typeof user !== 'object') return null;
        const name = asRecord(user).name ?? asRecord(user).username ?? null;
        return typeof name === 'string' && name !== '' ? name : null;
    }

    private async slowDown(slackUser: string, url: string): Promise<boolean> {
        if (await RateLimiter.attempt('slack-user:' + slackUser, PER_MINUTE, () => true)) return true;
        await SlackClient.respond(url, SlackBlocks.ephemeral('That’s a lot in a minute. Try again shortly.'));
        return false;
    }
}
