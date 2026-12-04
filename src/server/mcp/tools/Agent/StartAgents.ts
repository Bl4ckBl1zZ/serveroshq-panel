/** App\Mcp\Tools\Agent\StartAgents (start_agents). */
import { transaction } from '@/server/db';
import { blank } from '@/server/laravel/validation/support';
import { AgentTask } from '@/server/models/AgentTask';
import type { Machine } from '@/server/models/Machine';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import { AgentTasks, type AgentTaskInput } from '@/server/support/Agents/AgentTasks';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { agentHosting } from '@/server/support/Extensions/AgentHosting';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { ReleaseSpec } from '@/server/support/Workflows/ReleaseSpec';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Agents } from './Agents';

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

export class StartAgents extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Agent\\StartAgents';

    override enabled(): boolean {
        return Agents.enabled();
    }

    name(): string {
        return 'start_agents';
    }

    title(): string {
        return 'Start coding agents on a machine';
    }

    description(): string {
        return (
            'Starts a task for coding agents (Claude Code, Codex or OpenCode) on one of the workspace’s own machines, like sending from the Agents page. Up to ' +
            AgentTask.MAX_AGENTS +
            ' agents each work on it on their own, in the machine’s Coding agent container, with the workspace’s own AI key. ' +
            'With a repository, each agent clones it, works on a branch of its own and (unless pull_requests is false) opens its own pull request. Pass pull_request (a GitHub PR link, owner/name#12, or a number with repo) to work on an open PR: agents start from its branch and open their pull requests into it. ' +
            'A machine fits about one agent per ' +
            AgentTasks.GB_PER_AGENT +
            ' GB of memory (at most ' +
            AgentTasks.MAX_SLOTS +
            ' at once): the rest wait in line and start as agents finish. when “tonight” waits for 1am on the machine’s clock and a quiet machine. ' +
            'Agents run code on the machine, so this needs a connection allowed to run commands, two-factor authentication and Pro. Say what will run where and how many, and check with the person first. ' +
            'Returns the task: follow it with get_agent_task, add agents or a follow-up with add_agents, stop it with stop_agent_task. list_agent_machines shows where agents can run.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                prompt: Schema.string('What the agents should do, in plain words, as the person would write it.', null, AgentSpec.MAX_PROMPT),
                agents: Schema.integer('How many agents work on it, each on its own (1–' + AgentTask.MAX_AGENTS + ', default 1).', 1, AgentTask.MAX_AGENTS),
                machine: Schema.machine('Where they run: a machine’s id or name. Leave it out to use the online machine with a Coding agent container and the most room.'),
                on_serveros: Schema.boolean(
                    'Run them on ServerOS’s own machines instead of the workspace’s, when list_agent_machines offers that: paid for in agent time, and a machine takes a few minutes to start.',
                ),
                container: Schema.string('Optional: the container they run in, by key or name (list_agent_machines). Defaults to the machine’s Coding agent container.', null, 255),
                pull_request: Schema.string('Optional: an open pull request to work on: its GitHub link, owner/name#12, or its number with repo.', null, 300),
                repo: Schema.string('Optional: the GitHub repository, as owner/name or its URL. Without one, agents work in the container itself and open no pull request.', null, 200),
                branch: Schema.string('Optional: the branch to start from (default main, or the pull request’s branch).', null, 200),
                pull_requests: Schema.boolean('Whether each agent opens a pull request with its change (default true when there’s a repository).'),
                agent: Schema.string('Which agent (default claude).', Object.keys(AgentSpec.AGENTS)),
                model: Schema.string('Optional: the model, like opus, sonnet or gpt-5-codex. OpenCode needs one, like ollama/qwen3-coder:30b.', null, 80),
                title: Schema.string('Optional: a short name for the task (default: the prompt’s first line).', null, 160),
                setup: Schema.string('Optional: a command to run in the repository first, like npm ci.', null, 500),
                check: Schema.string('Optional: a command that must pass before the agent hands its change back, like npm test.', null, 500),
                minutes: Schema.integer(
                    'Optional: each agent’s time limit (' + AgentSpec.MIN_MINUTES + '–' + AgentSpec.MAX_MINUTES + ' minutes).',
                    AgentSpec.MIN_MINUTES,
                    AgentSpec.MAX_MINUTES,
                ),
                when: Schema.string('now (default), or tonight: 1am on the machine’s clock, once it’s quiet.', ['now', 'tonight']),
            },
            ['prompt'],
        );
    }

    override scope(): string {
        return Scopes.COMMANDS;
    }

    override idempotent(): boolean {
        return false;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(
            args,
            {
                prompt: ['required', 'string', 'max:' + AgentSpec.MAX_PROMPT],
                agents: ['sometimes', 'integer', 'min:1', 'max:' + AgentTask.MAX_AGENTS],
                machine: ['sometimes', 'nullable', 'string', 'max:120'],
                on_serveros: ['sometimes', 'boolean'],
                container: ['sometimes', 'nullable', 'string', 'max:255'],
                pull_request: ['sometimes', 'nullable', 'string', 'max:300'],
                repo: ['sometimes', 'nullable', 'string', 'max:200'],
                branch: ['sometimes', 'nullable', 'string', 'max:200'],
                pull_requests: ['sometimes', 'boolean'],
                agent: ['sometimes', 'string', 'in:' + Object.keys(AgentSpec.AGENTS).join(',')],
                model: ['sometimes', 'nullable', 'string', 'max:80', 'regex:#^[A-Za-z0-9._:/\\[\\]-]{1,80}$#'],
                title: ['sometimes', 'nullable', 'string', 'max:160'],
                setup: ['sometimes', 'nullable', 'string', 'max:500'],
                check: ['sometimes', 'nullable', 'string', 'max:500'],
                minutes: ['sometimes', 'nullable', 'integer', 'min:' + AgentSpec.MIN_MINUTES, 'max:' + AgentSpec.MAX_MINUTES],
                when: ['sometimes', 'string', 'in:now,tonight'],
            },
            { 'model.regex': 'That isn’t a model name, like opus or gpt-5-codex.' },
        );
        if (str(data.prompt).trim() === '') {
            throw new ToolError('Write what the agents should do.');
        }
        const onServerOS = Boolean(data.on_serveros ?? false);
        await Agents.requireCanRun(context, onServerOS);

        const agent = str(data.agent ?? 'claude');
        if (agent === 'opencode' && blank(data.model ?? null)) {
            throw new ToolError('Choose OpenCode’s model, like ollama/qwen3-coder:30b.');
        }
        let machine: Machine;
        let container: string;
        if (onServerOS) {
            try {
                [machine, container] = await context.within(() => agentHosting().place(context.workspace, context.user, Math.trunc(Number(data.agents ?? 1))));
            } catch (e) {
                if (e instanceof RuntimeException) throw new ToolError(e.message);
                throw e;
            }
        } else {
            [machine, container] = await this.place(context, (data.machine as string | null | undefined) ?? null, (data.container as string | null | undefined) ?? null);
        }
        const [repo, branch, pr] = await this.source(context, data);

        const when = str(data.when ?? 'now');
        const input: AgentTaskInput = {
            prompt: str(data.prompt).trim(),
            title: (data.title as string | null | undefined) ?? null,
            machine_id: machine.id,
            service: container,
            agent,
            model: (data.model as string | null | undefined) ?? null,
            repo,
            branch,
            pull_request: repo !== null && Boolean(data.pull_requests ?? true),
            agents: Math.trunc(Number(data.agents ?? 1)),
            setup: (data.setup as string | null | undefined) ?? null,
            check: (data.check as string | null | undefined) ?? null,
            minutes: (data.minutes as number | null | undefined) ?? null,
        };
        if (pr !== null) {
            input.prompt = `You’re working on the open pull request ${pr} (branch ${branch}).\n\n` + input.prompt;
        }

        const tasks = AgentTasks.make();
        let task: AgentTask;
        let asked: { started: WorkflowRun[]; queued: number };
        try {
            [task, asked] = await context.within(() =>
                transaction(async () => {
                    const created = await tasks.create(context.workspace, context.user, input);
                    const requested = await tasks.request(created, context.user, created.agents, null, null, when);

                    return [created, requested] as const;
                }),
            );
        } catch (e) {
            if (e instanceof RuntimeException) throw new ToolError(e.message);
            throw e;
        }
        await context.record('agent.task', task.title, machine, { task: task.id, agents: task.agents });

        const started = asked.started.length;
        const waiting = asked.queued;

        return {
            task: {
                id: task.id,
                title: task.title,
                agent: AgentSpec.AGENTS[task.agent],
                model: task.model,
                repo: task.repo,
                branch: task.branch,
                pullRequest: pr,
                machine: { id: machine.id, name: machine.name },
                container,
                url: Agents.url(context, task),
            },
            started: asked.started.map((run) => run.id),
            waiting,
            note:
                when === 'tonight'
                    ? `${waiting} agent` + (waiting === 1 ? '' : 's') + ' will start tonight, around 1am on ' + machine.name + '’s clock, once it’s quiet.'
                    : waiting > 0
                      ? `${started} started on ${machine.name}; ${waiting} wait in line and start as the others finish. Follow them with get_agent_task.`
                      : `${started} started on ${machine.name}. Follow them with get_agent_task.`,
        };
    }

    /** The machine and container: as named, or the online machine with an agent container and the most room. */
    private async place(context: McpContext, machineRef: string | null, containerRef: string | null): Promise<[Machine, string]> {
        const boxes = await AgentTasks.machines(context.workspace);
        let machine: Machine;
        let box: (typeof boxes)[number] | undefined;
        if (!blank(machineRef)) {
            machine = await context.machine(machineRef);
            box = boxes.find((b) => b.id === machine.id);
        } else {
            box = boxes
                .filter((b) => b.online && b.containers.some((c) => c.agent === true))
                .sort((a, b) => b.slots - b.running - (a.slots - a.running))[0];
            if (box === undefined) {
                throw new ToolError(
                    'No online machine has a Coding agent container. The person can add one from the Agents page (' + context.url('/agents') + '), or name a machine and container.',
                );
            }
            machine = (await context.workspace.machines().findOrFail(box.id)) as Machine;
        }

        const containers = box?.containers ?? [];
        if (!blank(containerRef)) {
            const wanted = str(containerRef).replace(/^\/+/, '').toLowerCase();
            const found = containers.find((c) => c.key === containerRef || c.name.replace(/^\/+/, '').toLowerCase() === wanted);
            if (found === undefined) {
                throw new ToolError(
                    `No managed container “${str(containerRef)}” on ${machine.name}. Agents run in containers ServerOS manages: list_agent_machines shows them.`,
                );
            }

            return [machine, found.key];
        }
        const found = containers.find((c) => c.agent === true);
        if (found === undefined) {
            throw new ToolError(`${machine.name} has no Coding agent container. The person can add one from the Agents page, or name another managed container.`);
        }

        return [machine, found.key];
    }

    /** The repository and branch, from a pull request when one's given. */
    private async source(context: McpContext, data: Record<string, unknown>): Promise<[string | null, string, string | null]> {
        let repo = str(data.repo).trim();
        if (repo !== '') {
            const parsed = ReleaseSpec.github(repo);
            if (parsed === null) throw new ToolError('Give the repository as owner/name, or its GitHub URL.');
            repo = `${parsed[0]}/${parsed[1]}`;
        }
        const branch = str(data.branch).trim();
        const pr = str(data.pull_request).trim();
        if (pr === '') {
            if (!ReleaseSpec.validBranch(branch || 'main')) {
                throw new ToolError('That isn’t a branch name.');
            }

            return [repo || null, branch || 'main', null];
        }

        const link = this.pullRequestLink(pr, repo || null);
        const [owner, name] = AgentTasks.parsePr(link)!;
        if (repo !== '' && repo.toLowerCase() !== `${owner}/${name}`.toLowerCase()) {
            throw new ToolError(`That pull request is in ${owner}/${name}, not ${repo}.`);
        }
        const github = await AgentTasks.make().pullRequest(context.workspace, link, true);
        if (github === null || github.headRef === null) {
            throw new ToolError(
                `GitHub didn’t show ServerOS ${link}. The person may need to install the ServerOS GitHub app on ${owner}/${name} (Settings → Integrations).`,
            );
        }
        if (github.state !== 'open') {
            throw new ToolError(`${link} is ${github.state}. Agents work on open pull requests; pass repo and branch to start from a branch instead.`);
        }
        if (github.headRepo !== null && github.headRepo.toLowerCase() !== `${owner}/${name}`.toLowerCase()) {
            throw new ToolError(
                `${link} comes from a fork (${github.headRepo}), so agents can’t push to its branch. Start them on ${owner}/${name} with a branch instead.`,
            );
        }
        if (branch !== '' && branch !== github.headRef) {
            throw new ToolError(`${link} is on the branch ${github.headRef}, not ${branch}. Leave branch out to use it.`);
        }

        return [`${owner}/${name}`, github.headRef, link];
    }

    private pullRequestLink(given: string, repo: string | null): string {
        let link: string;
        const m =
            /^(?:https:\/\/)?github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})\/pull\/(\d{1,9})(?:[/?#].*)?$/.exec(given) ??
            /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})#(\d{1,9})$/.exec(given);
        const n = /^#?(\d{1,9})$/.exec(given);
        if (m !== null) {
            link = `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`;
        } else if (n !== null && repo !== null) {
            link = `https://github.com/${repo}/pull/${n[1]}`;
        } else {
            throw new ToolError(
                /^#?\d+$/.test(given)
                    ? 'Give repo too, so the pull request’s number means something: owner/name.'
                    : 'Give the pull request as its GitHub link, owner/name#12, or its number with repo.',
            );
        }
        if (AgentTasks.parsePr(link) === null) {
            throw new ToolError('That isn’t a GitHub pull request.');
        }

        return link;
    }
}
