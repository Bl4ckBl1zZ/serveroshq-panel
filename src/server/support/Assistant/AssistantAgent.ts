/**
 * App\Support\Assistant\AssistantAgent (app/Support/Assistant/AssistantAgent.php): Ask AI.
 * A chat with the workspace's model that does things with the MCP tools, as the person,
 * asking them to approve each change in the panel. The chat lives in the cache for six
 * hours; every step goes to the browser as an NDJSON event through `emit`.
 */
import { now } from '@/server/laravel/clock';
import { Cache } from '@/server/laravel/cache';
import { decrypt, DecryptException, encrypt } from '@/server/laravel/encrypter';
import { Str } from '@/server/laravel/str';
import { report } from '@/server/log';
import { Plan } from '@/server/enums/Plan';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { DiagnoseFix } from '@/server/jobs/DiagnoseFix';
import { McpContext } from '@/server/mcp/McpContext';
import { McpServer } from '@/server/mcp/McpServer';
import { Scopes } from '@/server/mcp/Scopes';
import type { Tool } from '@/server/mcp/Tool';
import { ToolError } from '@/server/mcp/ToolError';
import { type ToolRegistry, toolRegistry } from '@/server/mcp/ToolRegistry';
import { ServiceView } from '@/server/mcp/tools/Service/ServiceView';
import { ServiceWork } from '@/server/mcp/tools/Service/ServiceWork';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { MachineReadme } from '@/server/models/MachineReadme';
import type { Project } from '@/server/models/Project';
import type { ProjectLink } from '@/server/models/ProjectLink';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AiProviders } from '@/server/support/Ai/AiProviders';
import { isArr, mbSubstr, plainJson, prettyJson, toInt, toStr } from '@/server/support/Ai/php';
import { BackupDestinations } from '@/server/support/Backups/BackupDestinations';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import { type DocsSource, docsSource } from '@/server/support/Extensions/DocsSource';
import { FixAllowance } from '@/server/support/Fixes/FixAllowance';
import { filled } from '@/server/support/Integrations/php';
import { ProjectActions } from '@/server/support/Projects/ProjectActions';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { dashboardTheme } from '@/server/support/Theme/DashboardTheme';
import { AgentChat, type ChatTool, type ToolCall } from './AgentChat';
import { AssistantAllowance } from './AssistantAllowance';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;
export type Emit = (event: Record<string, unknown>) => void | Promise<void>;

export interface Chat {
    id: string;
    workspace_id: number;
    user_id: number;
    messages: Bag[];
    loaded: string[];
    pending: ToolCall[];
    allow_changes: boolean;
    model?: string;
    path?: string | null;
    images?: { type: string; data: string }[];
}

/** The browser closed the stream (PHP's connection_aborted()). */
export type Aborted = () => boolean;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const microtime = () => Date.now() / 1000;

function isList(value: unknown): value is unknown[] {
    return Array.isArray(value);
}

export class AssistantAgent {
    static readonly phpClass = 'App\\Support\\Assistant\\AssistantAgent';

    private static readonly TTL_HOURS = 6;

    /** Marks an argument kept encrypted in the cached chat. */
    private static readonly SEALED = '__sealed';
    static readonly IMAGES_PER_MESSAGE = 4;
    static readonly IMAGES_PER_CHAT = 8;
    static readonly IMAGE_BYTES = 4_000_000;
    /** Only the newest messages with images send them to the model again; older ones are mentioned. */
    private static readonly IMAGE_MESSAGES_SENT = 2;
    static readonly BUDGET_SECONDS = 840;
    static readonly CORE = ['get_workspace', 'list_machines', 'list_services', 'get_service', 'get_service_logs', 'list_deploys', 'list_templates', 'list_workflow_templates', 'get_job', 'search'];
    private static readonly MAX_LOADED = 24;
    private static readonly RESULT_CHARS = 6_000;
    private static readonly OLD_RESULT_CHARS = 700;
    private static readonly HISTORY = 40;
    private static readonly DOCS_CHARS = 3_500;
    private static readonly FOLLOW_SECONDS = 600;
    private static readonly KEEPALIVE_SECONDS = 10;
    private static readonly NO_APPROVAL = ['get_connection', 'update_dashboard_theme'];
    private static readonly ALWAYS_ASK = [
        'install_packages', 'install_updates', 'create_package_rollout', 'open_port', 'close_port', 'reboot_machine',
        'create_workflow', 'update_workflow', 'run_workflow',
        'invite_member', 'change_member_role', 'update_workspace', 'publish_dashboard_theme',
        'deploy_from_git', 'deploy_template', 'deploy_new_version', 'update_app_settings', 'update_site_settings', 'set_app_domain', 'clone_service', 'connect_project_app',
        'create_machine_policy', 'update_machine_policy', 'update_backup_settings', 'add_backup_destination', 'update_alert_settings', 'start_maintenance',
        'adopt_service', 'mute_monitor', 'pause_monitor', 'post_status_incident', 'update_status_incident',
    ];
    private static readonly SHOWS_PAGE = ['get_machine', 'get_service', 'get_app', 'get_workflow', 'get_workflow_run', 'get_monitor', 'get_status_page'];

    private chat!: Chat;
    private context!: McpContext;
    private emit!: Emit;
    private aborted: Aborted = () => false;
    private toolCalls = 0;
    private deadline = 0;
    private changed = false;
    private nudged = false;
    private suggested: string[] = [];

    constructor(
        private readonly model: AgentChat = AgentChat.make(),
        private readonly providers: AiProviders = AiProviders.make(),
        private readonly registry: ToolRegistry = toolRegistry(),
        private readonly server: McpServer = new McpServer(registry),
        private readonly docs: DocsSource = docsSource(),
    ) {}

    static async load(id: string | null, workspace: Workspace, user: User): Promise<Chat> {
        const stored = id !== null ? await AssistantAgent.stored(id) : null;
        if (stored === null || stored.workspace_id !== workspace.id || stored.user_id !== user.id) {
            return { id: Str.uuid(), workspace_id: workspace.id, user_id: user.id, messages: [], loaded: [], pending: [], allow_changes: false };
        }

        return stored;
    }

    static async reload(chat: Chat): Promise<Chat> {
        const stored = await AssistantAgent.stored(chat.id);

        return stored !== null && stored.workspace_id === chat.workspace_id && stored.user_id === chat.user_id ? stored : chat;
    }

    /** Stops the loops early when the browser went away (PHP's connection_aborted()). */
    whenAborted(aborted: Aborted): this {
        this.aborted = aborted;
        return this;
    }

    async ask(chat: Chat, workspace: Workspace, user: User, message: string, path: string | null, emit: Emit, model: string | null = null, images: { type: string; data: string }[] = []): Promise<void> {
        if (model !== null) chat.model = model;
        await this.begin(chat, workspace, user, emit);
        for (const call of this.chat.pending) {
            this.chat.messages.push({ role: 'tool', id: call.id, name: call.name, content: 'Not run: the person sent a new message instead of approving it.' });
            await this.emit({ type: 'result', id: call.id, ok: false, state: 'skipped', summary: 'Skipped' });
        }
        this.chat.pending = [];
        this.chat.path = path;
        const said: Bag = { role: 'user', content: message !== '' ? message : '(Sent images, no words.)' };
        if (images.length > 0) {
            this.chat.images = [...(this.chat.images ?? []), ...images];
            const total = this.chat.images.length;
            said.images = Array.from({ length: images.length }, (_, i) => total - images.length + i);
        }
        this.chat.messages.push(said);
        await this.loop();
    }

    async decide(chat: Chat, workspace: Workspace, user: User, callId: string, approve: boolean, always: boolean, emit: Emit): Promise<void> {
        await this.begin(chat, workspace, user, emit);
        const call = this.chat.pending[0] ?? null;
        if (call === null || call.id !== callId) {
            await this.emit({ type: 'error', message: 'That change isn’t waiting any more.' });
            await this.save();

            return;
        }
        this.chat.pending.shift();
        await this.save();

        if (!approve) {
            this.chat.messages.push({ role: 'tool', id: call.id, name: call.name, content: 'The person declined this, so it wasn’t run. Don’t try it again unless they ask; ask what they’d like instead.' });
            await this.emit({ type: 'result', id: call.id, ok: false, state: 'declined', summary: 'Declined' });
            for (const rest of this.chat.pending) {
                this.chat.messages.push({ role: 'tool', id: rest.id, name: rest.name, content: 'Not run: the person declined the change before it.' });
                await this.emit({ type: 'result', id: rest.id, ok: false, state: 'skipped', summary: 'Skipped' });
            }
            this.chat.pending = [];
        } else {
            if (always) this.chat.allow_changes = true;
            await this.safeRun(call, true);
            await this.save();
            if (!(await this.drain())) {
                await this.save();

                return;
            }
        }

        await this.loop();
    }

    private async begin(chat: Chat, workspace: Workspace, user: User, emit: Emit): Promise<void> {
        this.chat = chat;
        this.emit = emit;
        this.deadline = microtime() + AssistantAgent.BUDGET_SECONDS;
        this.context = new McpContext(workspace, user, null, 'assistant', [Scopes.READ, Scopes.WRITE]);
        const ai = await this.providers.forChat(workspace, chat.model ?? null);
        await this.emit({ type: 'chat', id: chat.id, model: ai.own ? `${ai.provider}:${ai.model}` : null });
    }

    private async loop(): Promise<void> {
        let ai = await this.providers.forChat(this.context.workspace, this.chat.model ?? null);
        if ((this.chat.images ?? []).length > 0) ai = AiProviders.forImages(ai);
        let instructions: string | null = null;

        try {
            for (let turn = 0; turn < AssistantAllowance.MAX_TURNS; turn++) {
                if (this.aborted()) break;
                if (microtime() > this.deadline) {
                    await this.emit({ type: 'text', text: 'That took longer than one message can. Tell me to carry on and I’ll pick up where I stopped.' });
                    break;
                }
                this.trim();
                instructions ??= await this.instructions();
                // A theme is a whole stylesheet in one tool call, longer than an answer usually is.
                const maxTokens = this.chat.loaded.includes('update_dashboard_theme') ? 6000 : 1600;
                const tools = await this.toolDefinitions();
                const answer = await this.model.turn(ai, instructions, this.withImages(AiProviders.seesImages(ai)), tools, maxTokens);

                if (answer.text !== '') await this.emit({ type: 'text', text: answer.text });
                if (ai.provider !== 'openai') {
                    answer.calls = answer.calls.map((call) => ({ ...call, id: 'call_' + Str.random(24).toLowerCase() }));
                }
                const message: Bag = { role: 'assistant', content: answer.text, calls: answer.calls };
                if (answer.openai_output !== undefined) {
                    message.openai_output = answer.openai_output;
                    message.openai_model = ai.model;
                }
                this.chat.messages.push(message);

                if (answer.calls.length === 0) {
                    if (!this.changed && !this.nudged && AssistantAgent.claimsAction(answer.text)) {
                        this.nudged = true;
                        this.chat.messages.push({ role: 'user', content: '(ServerOS: you described a change but didn’t make it, so nothing has happened yet. If you know what to do, call the tool now; the person approves it in the panel. If something is missing, ask for exactly that. Don’t say it’s started.)' });
                        continue;
                    }
                    const named = this.nudged ? null : await this.namesTool(answer.text, tools);
                    if (!this.nudged && named !== null) {
                        this.nudged = true;
                        this.chat.messages.push({ role: 'user', content: `(ServerOS: you wrote about ${named} instead of calling it. If it’s part of what they asked for, call it now; nobody else will.)` });
                        continue;
                    }
                    if (!this.nudged && AssistantAgent.asksLeave(answer.text)) {
                        this.nudged = true;
                        this.chat.messages.push({ role: 'user', content: '(ServerOS: don’t ask for the go-ahead in words: the person approves each change in the panel. If this step is part of what they asked for, call the tool now. Only ask if it’s a real choice they haven’t made.)' });
                        continue;
                    }
                    break;
                }

                // Draining or approving calls must leave the assistant's history intact.
                this.chat.pending = [...answer.calls];
                if (!(await this.drain())) {
                    await this.save();

                    return;
                }

                if (turn === AssistantAllowance.MAX_TURNS - 1) {
                    await this.emit({ type: 'text', text: 'That took more steps than I’m allowed for one message. Tell me to carry on and I’ll pick up where I stopped.' });
                }
            }
        } catch (e) {
            if (e instanceof RuntimeException) {
                await this.emit({ type: 'error', message: e.message });
            } else {
                report(e);
                await this.emit({ type: 'error', message: 'Something went wrong. Try again in a moment.' });
            }
        }

        await this.save();
    }

    private async drain(): Promise<boolean> {
        for (;;) {
            const call = this.chat.pending[0] ?? null;
            if (call === null) break;
            const tool = await this.registry.find(call.name);
            if (tool !== null && (await this.usable(tool)) && !this.isLoaded(tool)) this.loadTool(tool);
            if (tool !== null && this.needsApproval(tool) && (await this.usable(tool))) {
                this.changed = true;
                await this.emit(await this.approval(call, tool));

                return false;
            }
            this.chat.pending.shift();

            if (this.toolCalls >= AssistantAllowance.MAX_TOOL_CALLS || microtime() > this.deadline) {
                this.chat.messages.push({ role: 'tool', id: call.id, name: call.name, content: 'Not run: this message has used all its steps or time. Tell the person where you got to.' });
                continue;
            }
            await this.safeRun(call, false);
            await this.save();
        }

        return true;
    }

    private async safeRun(call: ToolCall, approved: boolean): Promise<void> {
        const before = this.chat.messages.length;
        try {
            await this.runCall(call, approved);
        } catch (e) {
            report(e);
            const answered = this.chat.messages.slice(before).some((m) => m.role === 'tool' && m.id === call.id);
            if (!answered) {
                this.chat.messages.push({ role: 'tool', id: call.id, name: call.name, content: 'Error: something went wrong running this. It may or may not have happened: check before trying again.' });
            }
            await this.emit({ type: 'result', id: call.id, ok: false, state: 'failed', summary: 'Something went wrong running this. It may or may not have happened: check before trying again.' });
        }
    }

    private async runCall(call: ToolCall, approved: boolean): Promise<void> {
        this.toolCalls++;
        const tool = await this.registry.find(call.name);
        if (tool !== null && tool.scope() !== Scopes.READ && !AssistantAgent.NO_APPROVAL.includes(tool.name())) this.changed = true;
        const title = tool?.title() ?? AssistantAgent.virtualTitle(call.name);
        if (!approved) {
            await this.emit({ type: 'step', id: call.id, tool: call.name, title, detail: AssistantAgent.detail(call.arguments) });
        } else {
            await this.emit({ type: 'running', id: call.id });
        }

        let ok: boolean;
        let data: unknown;
        if (call.name === 'load_tools') [ok, data] = await this.loadTools(call.arguments);
        else if (call.name === 'investigate_problem') [ok, data] = await this.investigate(call.arguments);
        else if (call.name === 'add_image_to_theme') [ok, data] = await this.addImageToTheme(call.arguments);
        else if (tool === null) [ok, data] = [false, `There’s no tool called ${call.name}.`];
        else if (!(await this.usable(tool))) [ok, data] = [false, (await this.registry.denial(tool, this.context)) ?? 'Ask AI can’t use that tool. Do it in the dashboard.'];
        else [ok, data] = await this.server.execute(tool, call.arguments, this.context);

        let outcome: { ok: boolean; summary: string; job: Bag } | null = null;
        const jobId = ok && isArr(data) && tool !== null && tool.scope() !== Scopes.READ ? AssistantAgent.jobId(data as Bag) : null;
        if (jobId !== null) outcome = await this.follow(call.id, jobId);

        let text = typeof data === 'string' ? data : plainJson(data) || '{}';
        if (outcome !== null) {
            ok = outcome.ok;
            text = Str.limit(text, 2_500, ' …') + '\n\nServerOS followed the job it started until it finished: ' + (plainJson(outcome.job) || '{}');
        }
        this.chat.messages.push({ role: 'tool', id: call.id, name: call.name, content: (ok ? '' : 'Error: ') + Str.limit(text, AssistantAgent.RESULT_CHARS, ' …(cut short)') });

        const url = ok && isArr(data) ? AssistantAgent.pageUrl(data as Bag) : null;
        const follow = url !== null && (tool === null || tool.scope() !== Scopes.READ || AssistantAgent.SHOWS_PAGE.includes(tool.name()));
        await this.emit({
            type: 'result',
            id: call.id,
            ok,
            state: ok ? 'done' : 'failed',
            summary: outcome !== null ? outcome.summary : ok ? AssistantAgent.summary(data as Bag | string) : Str.limit(text, 220),
            url,
        });
        if (follow) await this.emit({ type: 'navigate', url, target: call.name });
    }

    private async follow(callId: string, jobId: string): Promise<{ ok: boolean; summary: string; job: Bag } | null> {
        let job: DaemonJob;
        try {
            job = await ServiceWork.job(this.context, jobId);
        } catch (e) {
            if (e instanceof ToolError) return null;
            throw e;
        }

        const deadline = Math.min(microtime() + AssistantAgent.FOLLOW_SECONDS, this.deadline);
        let shown: string | null = null;
        let sent = microtime();
        while (!McpContext.FINISHED.includes(job.state) && microtime() < deadline && !this.aborted()) {
            const phase = Str.ucfirst(toStr(job.phase || job.state).replace(/_/g, ' '));
            const log = (Array.isArray(job.log) ? (job.log as unknown[]) : []).map((line) => toStr(line).trim()).filter((line) => line !== '');
            const current = phase + '…' + (log.length > 0 ? ' ' + Str.limit(log[log.length - 1], 90) : '');
            if (current !== shown) {
                await this.emit({ type: 'result', id: callId, ok: true, state: 'running', summary: current });
                shown = current;
                sent = microtime();
            } else if (microtime() - sent >= AssistantAgent.KEEPALIVE_SECONDS) {
                await this.emit({ type: 'ping' });
                sent = microtime();
            }
            await sleep(2000);
            await job.refresh();
        }

        const finished = McpContext.FINISHED.includes(job.state);
        const jobError = isArr(job.error) ? (job.error as Bag).message : null;
        let error: string | null = typeof jobError === 'string' && jobError.trim() !== '' ? jobError : null;
        if (error === null) {
            const explained = await DeployFailure.explain(job);
            const states: Record<string, string> = { timed_out: 'it took too long and was stopped', refused: 'the machine refused it', cancelled: 'it was cancelled', stale: 'the machine stopped answering' };
            error = explained?.cause ?? states[job.state] ?? null;
        }
        const view = await ServiceView.job(this.context, job, job.state === 'succeeded' ? 5 : 40);
        const tail = isArr(view.error) ? (view.error as Bag).output_tail : null;
        const line = DeployFailure.keyLine(isList(tail) ? tail : isArr(tail) ? Object.values(tail) : []);
        if (line !== null && typeof error === 'string' && !error.includes(line)) {
            error = error.replace(/[. ]+$/, '') + `. The machine said: ${line}`;
        }

        return {
            ok: !finished || job.state === 'succeeded',
            summary: !finished ? 'Still going: it carries on in the background' : job.state === 'succeeded' ? 'Finished' : Str.limit('Failed' + (typeof error === 'string' ? ': ' + error : ''), 220),
            job: AssistantAgent.withoutNoise(view),
        };
    }

    private static withoutNoise(job: Bag): Bag {
        const noise = (line: unknown) =>
            typeof line === 'string' && /^\s*(\[[^\]]+\]\s*)?PHP (Deprecated|Notice|Warning):|^DEPRECATED: The legacy builder|^\s*(Install the buildx|https:\/\/docs\.docker\.com\/go\/buildx)/.test(line);
        const clean = (lines: unknown) => (isList(lines) ? lines : Object.values(lines as object)).filter((line) => !noise(line)).slice(-30);
        const out: Bag = { ...job };
        if (isArr(out.log)) out.log = clean(out.log);
        if (isArr(out.error) && isArr(out.error.output_tail)) {
            out.error = { ...out.error, output_tail: clean(out.error.output_tail) };
            out.error.note =
                'output_tail is the end of what the app or build printed before it failed (warnings left out). A release that failed its health check has been removed, so there are no logs of it to read anywhere else: the cause is here.';
        }

        return out;
    }

    private static jobId(data: Bag): string | null {
        const id = data.jobId ?? (isArr(data.job) ? (data.job.id ?? null) : null);

        return typeof id === 'string' && id !== '' ? id : null;
    }

    private static claimsAction(text: string): boolean {
        return /\b(I['’]ll (deploy|create|set up|install|restart|start|configure|add|run)|I will (deploy|create|set up|install|restart|start|configure|add|run)|(deploy|deployment|install|workflow|rollout)\s+(has\s+)?(started|queued|is running|is under way)|is being (deployed|installed|created)|I['’]ve (deployed|started|created|installed|set up|queued))/iu.test(text);
    }

    private async namesTool(text: string, tools: ChatTool[]): Promise<string | null> {
        // A model may name a core tool from the catalogue before loading its schema.
        for (const name of new Set([...AssistantAgent.CORE, ...tools.map((tool) => tool.name)])) {
            if (!text.includes(name) || !new RegExp('\\b' + name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '\\b').test(text)) continue;
            if (tools.some((tool) => tool.name === name)) return name;
            const tool = await this.registry.find(name);
            if (tool && await this.usable(tool)) {
                this.loadTool(tool);
                return name;
            }
        }

        return null;
    }

    private static asksLeave(text: string): boolean {
        return /(shall I|should I (go ahead|proceed|continue)|let me know if you(['’]d| would) like me to|would you like me to (proceed|go ahead|continue|do)|do you want me to (proceed|go ahead|continue)|want me to proceed)/iu.test(text);
    }

    private needsApproval(tool: Tool): boolean {
        if (tool.scope() === Scopes.READ || AssistantAgent.NO_APPROVAL.includes(tool.name())) return false;

        return tool.destructive() || AssistantAgent.ALWAYS_ASK.includes(tool.name()) || !this.chat.allow_changes;
    }

    private async usable(tool: Tool): Promise<boolean> {
        return tool.scope() !== Scopes.COMMANDS && (await this.registry.denial(tool, this.context)) === null;
    }

    private async approval(call: ToolCall, tool: Tool): Promise<Bag> {
        let url: string | null = null;
        const machine = call.arguments.machine;
        if (typeof machine === 'string' || (typeof machine === 'number' && Number.isInteger(machine))) {
            try {
                url = this.context.workspace.url('/machines/' + (await this.context.machine(machine)).id);
            } catch (e) {
                if (!(e instanceof ToolError)) throw e;
            }
        }

        return {
            type: 'approval',
            id: call.id,
            tool: tool.name(),
            title: tool.title(),
            detail: AssistantAgent.detail(call.arguments),
            fields: AssistantAgent.fields(call.arguments),
            destructive: tool.destructive(),
            alwaysAsk: tool.destructive() || AssistantAgent.ALWAYS_ASK.includes(tool.name()),
            url,
        };
    }

    private async loadTools(args: Bag): Promise<[boolean, Bag | string]> {
        const raw = args.names ?? [];
        const names = (isList(raw) ? raw : isArr(raw) ? Object.values(raw) : [raw]).map((n) => toStr(n)).filter((n) => n !== '');
        const loaded: string[] = [];
        const missing: string[] = [];
        for (const name of names.slice(0, 8)) {
            const tool = await this.registry.find(name);
            if (tool === null || !(await this.usable(tool))) {
                missing.push(name);
                continue;
            }
            loaded.push(name);
        }
        this.chat.loaded = [...new Set([...loaded, ...this.chat.loaded])].slice(0, AssistantAgent.MAX_LOADED);

        const answer: Bag = {};
        if (loaded.length > 0) answer.loaded = loaded;
        if (missing.length > 0) answer.not_available = missing;
        answer.next = loaded.length > 0 ? 'They’re yours from your next step: call them.' : 'None of those can be used here. Pick names from the list.';

        return [loaded.length > 0, answer];
    }

    private isLoaded(tool: Tool): boolean {
        return this.suggested.includes(tool.name()) || this.chat.loaded.includes(tool.name());
    }

    private loadTool(tool: Tool): void {
        this.chat.loaded = [...new Set([tool.name(), ...this.chat.loaded])].slice(0, AssistantAgent.MAX_LOADED);
    }

    private async investigate(args: Bag): Promise<[boolean, Bag | string]> {
        const workspace = this.context.workspace;
        let machine: Machine;
        let service: Bag | null = null;
        try {
            if (!workspace.hasAutomations()) {
                throw new ToolError('The server agent isn’t included in this workspace’s plan. Tell the person, and look at the logs yourself instead.');
            }
            await this.context.require(WorkspacePermission.ManageMachines);
            machine = await this.context.machine(args.machine ?? '');
            service = filled(args.service ?? null) ? ((await this.context.service(machine, args.service)) as unknown as Bag) : null;
            const why = await FixAllowance.refuse(workspace);
            if (why !== null) throw new ToolError(why);
        } catch (e) {
            if (e instanceof ToolError) return [false, e.message];
            throw e;
        }

        const fix = await AgentFix.query().create({
            workspace_id: workspace.id,
            machine_id: machine.id,
            service_key: service?.key ?? null,
            service_name: service?.name ?? null,
            user_id: this.context.user.id,
            source: 'manual',
            note: filled(args.note ?? null) ? mbSubstr(toStr(args.note), 0, 1000) : null,
            state: 'investigating',
        });
        await Activity.record(workspace, 'fix.start', service?.name ?? machine.name, machine, this.context.user, { fix: fix.id, via: 'assistant', client: 'Ask AI' });
        await DiagnoseFix.dispatch(fix.id);

        return [
            true,
            {
                fix: fix.id,
                state: 'investigating',
                url: workspace.url('/fixes?fix=' + fix.id),
                next: 'The server agent is looking into it now; it takes a minute. Its diagnosis and any steps to approve show on the Fixes page. Tell the person that.',
            },
        ];
    }

    private async addImageToTheme(args: Bag): Promise<[boolean, Bag | string]> {
        const images = this.chat.images ?? [];
        const number = toInt(args.image ?? 0);
        const image = number >= 1 ? (images[number - 1] ?? null) : null;
        if (image === null) {
            return [false, 'There’s no image number ' + number + ' in this chat. They’re numbered from 1 in the order the person sent them.'];
        }
        if (!(await this.context.can(WorkspacePermission.ManageSettings))) {
            return [false, 'Their role doesn’t let them change the theme.'];
        }

        let saved: { name: string; url: string };
        try {
            const extension = image.type === 'image/png' ? 'png' : image.type === 'image/webp' ? 'webp' : image.type === 'image/gif' ? 'gif' : 'jpg';
            saved = await dashboardTheme().addImageData(this.context.workspace, this.context.user, Buffer.from(image.data, 'base64'), extension, Str.slug(toStr(args.name ?? '')) || 'chat-image');
        } catch (e) {
            if (e instanceof Error && e.name === 'InvalidArgumentException') return [false, e.message];
            throw e;
        }

        return [true, { summary: 'Saved as ' + saved.name, name: saved.name, css: `url(${saved.url})` }];
    }

    private async toolDefinitions(): Promise<ChatTool[]> {
        const tools: ChatTool[] = [];
        for (const name of [...new Set([...this.suggested, ...this.chat.loaded])]) {
            const tool = await this.registry.find(name);
            if (tool !== null && (await this.usable(tool))) {
                const summary = tool.phpClass().startsWith('App\\Mcp\\Tools\\') ? SUMMARIES[name] : null;
                tools.push({ name, description: summary ?? tool.description(), schema: tool.inputSchema() as Record<string, unknown> });
            }
        }

        tools.push({
            name: 'load_tools',
            description: 'Load up to eight listed tools by name for the next step.',
            schema: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' }, maxItems: 8, description: 'Tool names, exactly as listed.' } }, required: ['names'], additionalProperties: false },
        });
        if ((this.chat.images ?? []).length > 0 && (await this.context.can(WorkspacePermission.ManageSettings))) {
            tools.push({
                name: 'add_image_to_theme',
                description:
                    'Save an image the person attached in this chat to the workspace’s theme images, so the dashboard theme can show it (for a background, say). Returns its url() for CSS. Only when they want the picture itself on the dashboard, not for reference images you only match colours from.',
                schema: {
                    type: 'object',
                    properties: {
                        image: { type: 'integer', minimum: 1, description: 'Which attached image, numbered from 1 in the order they were sent.' },
                        name: { type: 'string', maxLength: 40, description: 'A short file name, like minions.' },
                    },
                    required: ['image'],
                    additionalProperties: false,
                },
            });
        }
        tools.push({
            name: 'investigate_problem',
            description:
                'Ask ServerOS’s server agent to look into a problem on a machine or one of its services: it reads the state, logs and failed jobs, writes a diagnosis, and proposes fixes the person approves on the Fixes page. Use it when something is broken and the cause isn’t obvious. Needs a plan that includes the server agent; counts against the hour’s investigations.',
            schema: {
                type: 'object',
                properties: {
                    machine: { type: 'string', description: 'The machine: its id or name.' },
                    service: { type: 'string', description: 'The service, if it’s about one: its key or name.' },
                    note: { type: 'string', description: 'What the person says is wrong, in their words.', maxLength: 1000 },
                },
                required: ['machine'],
                additionalProperties: false,
            },
        });

        return tools;
    }

    /** Prefer read tools named by this question. Everything else remains loadable by name. */
    private async catalogue(question: string): Promise<string> {
        const words = new Set(question.toLowerCase().match(/[a-z0-9]+/g));
        const groups: { title: string; names: string[]; score: number }[] = [];
        const scores = new Map<string, number>();
        const matches: string[] = [];
        const byScore = (a: string, b: string) => scores.get(b)! - scores.get(a)!;

        for (const group of await this.registry.grouped()) {
            const names: string[] = [];
            for (const tool of group.tools) {
                if (!(await this.usable(tool))) continue;
                const name = tool.name();
                const parts = name.split('_');
                const terms = parts.length > 1 ? parts.slice(1) : parts;
                const hits = terms.filter((part) => words.has(part) || (part.endsWith('s') && words.has(part.slice(0, -1)))).length;
                scores.set(name, hits + hits / terms.length);
                if (hits === terms.length && tool.scope() === Scopes.READ &&
                    (AssistantAgent.CORE.includes(name) || (parts[0] === 'list' && terms.every((part) => words.has(part))))) {
                    matches.push(name);
                }
                names.push(name);
            }
            if (!names.length) continue;
            const title = group.phpClass.split('\\').pop()!.replace(/Tools$/, '');
            names.sort(byScore);
            groups.push({ title, names, score: scores.get(names[0])! });
        }

        // Include the workspace, service library and name lookup even on follow-up questions.
        this.suggested = [...matches.sort(byScore).slice(0, 3), 'get_workspace', 'list_templates', 'search'];
        return groups.sort((a, b) => b.score - a.score).flatMap(({ title, names }) => {
            const other = names.filter((name) => !this.suggested.includes(name));
            return other.length ? [title + ': ' + other.join(', ')] : [];
        }).join('\n');
    }

    private async instructions(): Promise<string> {
        const workspace = this.context.workspace;
        const user = this.context.user;
        const actions = ProjectActions.make();
        const lines: string[] = [];
        for (const m of await workspace.machines().select('id', 'name', 'environment', 'services_count', 'last_seen_at', 'inventory').orderBy('name').limit(25).get()) {
            // ProjectActions.status can only find deploys in the machine's service inventory.
            const deployed = (m.inventory?.services == null ? [] : await actions.deployed(m))
                .slice(0, 15)
                .map((d) => `${d.name} (${d.kind})`)
                .join(', ');
            lines.push(
                `- #${m.id} ${m.name} (${String(m.environment)}, ${m.services_count} services` +
                    (m.last_seen_at?.gt(now().subMinutes(5)) ? '' : ', offline') +
                    ')' +
                    (deployed !== '' ? `\n  ServerOS deployed: ${deployed}` : ''),
            );
        }
        const machines = lines.join('\n') || '- none yet: they need to connect one first (Machines › Connect machine).';
        const effective = workspace.effectivePlan();
        const plan = effective !== null ? Plan.label(effective) : 'no plan';
        const firstName = Str.before(toStr(user.name), ' ');
        const path = this.chat.path ?? '/';
        let page = '';
        const projectMatch = /^\/projects\/([a-z0-9]{6,20})/.exec(toStr(path));
        const project = projectMatch !== null ? ((await workspace.projects().where('uid', projectMatch[1]).first()) as Project | null) : null;
        if (project !== null) {
            const nodes = (await project.nodes().with('machine').get()) as ProjectNode[];
            const parts: string[] = [];
            for (const n of nodes) {
                const machine = (await n.related<Machine>('machine')) as Machine;
                parts.push(`${n.name} (${n.kind}, on ${machine.name}, ` + (ProjectActions.status(machine, n.name) ?? 'gone') + ')');
            }
            const links: string[] = [];
            for (const l of (await project.links().with('app', 'resource').get()) as ProjectLink[]) {
                const app = (await l.related<ProjectNode>('app')) as ProjectNode;
                const resource = (await l.related<ProjectNode>('resource')) as ProjectNode;
                links.push(`${app.name} → ${resource.name} (${l.state})`);
            }
            page = `\n- That's the project ${project.name} (id ${project.uid}). Its parts: ${parts.join('; ') || 'nothing yet'}. Connections: ${links.join('; ') || 'none'}.`;
        }
        const machineMatch = page === '' ? /\/machines\/(\d+)(?:\/|$)/.exec(toStr(path)) : null;
        if (machineMatch !== null) {
            const machine = (await workspace.machines().with('readme').find(Number.parseInt(machineMatch[1], 10))) as Machine | null;
            if (machine !== null) {
                const readme = await machine.related<MachineReadme | null>('readme');
                const intro = (readme?.sections as Bag | null | undefined)?.intro ?? null;
                page = `\n- That's the machine ${machine.name} (#${machine.id}).` + (typeof intro === 'string' ? ' Its readme says: ' + intro.replace(/\*\*|!!/g, '') : '');
            }
        }
        const role = (await this.context.can(WorkspacePermission.ManageMachines)) ? 'They can make changes.' : 'Their role can only look, not change things: say so if they ask for a change.';

        const asked = this.chat.messages.filter((m) => m.role === 'user');
        const catalogue = await this.catalogue(toStr(asked.at(-1)?.content));
        const question = asked
            .slice(-2)
            .map((m) => toStr(m.content))
            .join('\n');
        let budget = AssistantAgent.DOCS_CHARS;
        const found = await this.docs.search(question, 2);
        const docs = found
            .map((p) => {
                const body = Str.limit(p.body, Math.max(0, budget), '\n[…]');
                budget -= Buffer.byteLength(body);

                return `### ${p.title}\nURL: ${p.url}\n\n${body}`;
            })
            .filter((s) => s !== '')
            .join('\n\n---\n\n');
        const docsBlock = docs === '' ? '' : `\n\nDocs that match the question:\n\n${docs}`;
        const at = now().utc().format('D j M Y, H:i');

        return `You are Ask AI, the assistant inside the ServerOS panel. ServerOS is one panel for the Linux servers people already rent: a small daemon connects each machine, finds what's running, and ServerOS handles deploys, domains, backups, monitors, logs, alerts and workflows.

You answer questions, and you do things in the workspace with tools: the same tools AI apps use over ServerOS's MCP server. The person watches you work. Each tool you run shows as a step, and the panel follows you to the page you're working on.

How to work:
${PROMPT_RULES}

About the person:
- Name: ${firstName}. ${role}
- Workspace: ${workspace.name} on the ${plan} plan
- They're looking at: ${path}${page}
- It's ${at} UTC.
- Machines:
${machines}

Every other tool, by group (load_tools to use them):
${catalogue}${docsBlock}`;
    }

    /** The messages as the model gets them: the newest images attached as data, older ones mentioned. */
    private withImages(sees: boolean): Bag[] {
        const messages = this.chat.messages.map((m) => ({ ...m }));
        let sent = 0;
        for (let i = messages.length - 1; i >= 0; i--) {
            const refs: number[] = isList(messages[i].images) ? messages[i].images : [];
            if (messages[i].role !== 'user' || refs.length === 0) continue;
            const numbers = refs.map((n) => String(n + 1)).join(', ');
            if (!sees) {
                messages[i].content += '\n\n(ServerOS: they attached ' + refs.length + ' image(s) here, but this model can’t see images. Tell them, and say a Claude or OpenAI model can: they pick one from the model menu.)';
            } else if (sent < AssistantAgent.IMAGE_MESSAGES_SENT) {
                messages[i].image_data = refs.map((n) => this.chat.images?.[n] ?? null).filter((image) => image !== null);
                messages[i].content += `\n\n(ServerOS: attached image(s) number ${numbers}.)`;
                sent++;
            } else {
                messages[i].content += `\n\n(ServerOS: they attached image(s) number ${numbers} here earlier; you can’t see them any more.)`;
            }
            delete messages[i].images;
        }

        return messages;
    }

    private trim(): void {
        let messages = this.chat.messages;
        if (messages.length > AssistantAgent.HISTORY) {
            messages = messages.slice(-AssistantAgent.HISTORY);
            while (messages.length > 0 && messages[0].role !== 'user') messages.shift();
        }

        let lastUser: number | null = null;
        messages.forEach((m, i) => {
            if (m.role === 'user') lastUser = i;
        });
        messages = messages.map((m, i) => (m.role === 'tool' && lastUser !== null && i < lastUser ? { ...m, content: Str.limit(m.content, AssistantAgent.OLD_RESULT_CHARS, ' …(cut short)') } : m));

        this.chat.messages = messages;
    }

    private async save(): Promise<void> {
        await Cache.put(AssistantAgent.cacheKey(this.chat.id), AssistantAgent.sealed(this.chat, true), now().addHours(AssistantAgent.TTL_HOURS));
    }

    private static async stored(id: string): Promise<Chat | null> {
        const chat = await Cache.get(AssistantAgent.cacheKey(id));
        try {
            return isArr(chat) ? AssistantAgent.sealed(chat as unknown as Chat, false) : null;
        } catch (e) {
            if (e instanceof DecryptException) return null;
            throw e;
        }
    }

    /**
     * Encrypts the secret arguments of the chat's tool calls for the cache, or decrypts them
     * again: the calls waiting for approval, and those in the history the model sees. The cache
     * store never holds a tool argument like secret_key, a password or env values in plain
     * text. What the person types into the chat is kept as they typed it. Returns a copy: the
     * chat itself keeps the plain values.
     */
    private static sealed(chat: Chat, seal: boolean): Chat {
        const calls = (list: unknown): ToolCall[] =>
            (Array.isArray(list) ? list : []).map((call: ToolCall) => ({ ...call, arguments: AssistantAgent.seal(call.arguments ?? {}, seal) as Record<string, unknown> }));
        const messages = (Array.isArray(chat.messages) ? chat.messages : []).map((m) => {
            if (!isArr(m)) return m;
            const out: Bag = { ...m };
            if (m.calls !== undefined && m.calls !== null) out.calls = calls(m.calls);
            if (Array.isArray(m.openai_output)) {
                out.openai_output = (m.openai_output as unknown[]).map((item) =>
                    isArr(item) && Object.prototype.hasOwnProperty.call(item, 'arguments')
                        ? { ...item, arguments: (AssistantAgent.seal({ arguments: (item as Bag).arguments }, seal, true) as Bag).arguments }
                        : item,
                );
            }
            return out;
        });

        return { ...chat, pending: calls(chat.pending), messages };
    }

    /** Goes as deep as the arguments do. They come from the model's JSON, so they can't refer back to themselves. */
    private static seal(args: unknown, seal: boolean, secret = false): unknown {
        if (!isArr(args)) return args;
        const list = Array.isArray(args);
        const entries = list ? (args as unknown[]).map((v, i) => [String(i), v] as const) : Object.entries(args as Bag);
        const out: [string, unknown][] = [];
        for (const [key, value] of entries) {
            // A PHP array key that looks like an integer is an int, not a string.
            const stringKey = !list && !/^(0|-?[1-9]\d*)$/.test(key);
            const keys = isArr(value) && !Array.isArray(value) ? Object.keys(value as Bag) : null;
            if (!seal && keys !== null && keys.length === 1 && keys[0] === AssistantAgent.SEALED && typeof (value as Bag)[AssistantAgent.SEALED] === 'string') {
                out.push([key, decrypt((value as Bag)[AssistantAgent.SEALED])]);
            } else if (seal && value !== null && value !== undefined && typeof value !== 'boolean' && (secret || (stringKey && McpServer.isSecret(key)))) {
                out.push([key, { [AssistantAgent.SEALED]: encrypt(value) }]);
            } else if (isArr(value)) {
                out.push([key, AssistantAgent.seal(value, seal)]);
            } else {
                out.push([key, value]);
            }
        }

        return list ? out.map(([, v]) => v) : Object.fromEntries(out);
    }

    private static cacheKey(id: string): string {
        return `assistant:chat:${id}`;
    }

    private static virtualTitle(name: string): string {
        switch (name) {
            case 'load_tools':
                return 'Get tools ready';
            case 'investigate_problem':
                return 'Ask the server agent';
            case 'add_image_to_theme':
                return 'Add the image to the theme';
            default:
                return Str.headline(name);
        }
    }

    private static detail(args: Bag): string {
        const values: string[] = [];
        for (const [key, value] of Object.entries(McpServer.redact(args))) {
            if (['wait', 'log_lines', 'limit', 'confirm'].includes(key) || value === '[hidden]') continue;
            if (value !== null && typeof value !== 'object' && toStr(value) !== '') {
                values.push(typeof value === 'boolean' ? (value ? key : `no ${key}`) : toStr(value));
            } else if (isList(value) && value.length > 0 && value[0] !== null && typeof value[0] !== 'object') {
                values.push(value.slice(0, 6).map((v) => toStr(v)).join(', '));
            }
        }

        return Str.limit(values.slice(0, 4).join(' · '), 120);
    }

    private static fields(args: Bag): { label: string; value: string }[] {
        const rows: { label: string; value: string }[] = [];
        for (const [key, value] of Object.entries(args)) {
            if (key === 'wait' || key === 'confirm') continue;
            const scalar = value !== null && value !== undefined && typeof value !== 'object';
            const text =
                key === 'access_key' && typeof value === 'string'
                    ? BackupDestinations.maskKey(value)
                    : scalar && typeof value !== 'boolean' && McpServer.isSecret(key)
                      ? 'Hidden'
                      : typeof value === 'boolean'
                        ? value
                            ? 'Yes'
                            : 'No'
                        : value === null
                          ? 'None'
                          : typeof value !== 'object'
                            ? toStr(value)
                            : prettyJson(value);
            rows.push({ label: Str.ucfirst(key.replace(/_/g, ' ')), value: text });
        }

        return rows;
    }

    private static pageUrl(data: Bag): string | null {
        for (const key of ['deploymentsUrl', 'pageUrl', 'url']) {
            if (typeof data[key] === 'string') return data[key];
        }
        for (const value of Object.values(data)) {
            if (isArr(value) && !isList(value)) {
                for (const key of ['deploymentsUrl', 'pageUrl', 'url']) {
                    if (typeof (value as Bag)[key] === 'string') return (value as Bag)[key];
                }
            }
        }

        return null;
    }

    private static summary(data: Bag | string): string {
        if (typeof data === 'string') return Str.limit(data, 120);
        if (isList(data)) return data.length + ' found';
        if (typeof data.summary === 'string') return Str.limit(data.summary, 120);
        const state = (isArr(data.job) ? data.job.state : undefined) ?? data.state ?? null;
        if (typeof state === 'string') return Str.ucfirst(state.replace(/_/g, ' '));
        for (const key of ['items', 'machines', 'services', 'templates', 'workflows', 'monitors', 'results', 'jobs', 'deploys']) {
            if (isList(data[key])) return data[key].length + ' found';
        }

        return 'Done';
    }
}

/** Assistant summaries only. MCP clients still get the tools' full descriptions. */
const SUMMARIES: Record<string, string> = {
    get_workspace: 'Workspace details, plan, usage, access, resource counts, items needing attention and panel URL.',
    list_machines: 'Machine IDs, state, tags, maintenance, usage and last reading. Page with offset while more is true. Look up a machine for details.',
    list_services: 'Latest scan, live releases only. Use machine ID and service key in other tools. Check stale machines and hidden counts before concluding a service is missing.',
    get_service: 'One service, its controls, warnings, recent jobs, usage and deployed code. Find its key in the service list.',
    get_service_logs: 'Latest lines from an online machine for an adopted service, oldest first. If pending, check the job. For collected history look for the Logs tools.',
    list_deploys: 'Recent deploys, newest first, with job IDs, live status, source, commit, domains, errors and next steps. Filter by app only with a machine.',
    list_templates: 'Deployable service templates. Stacks are ready to run. Apps build a repository. Detect its settings first. Pass a template key for all settings, needs and secrets. Never accept a licence for the person.',
    list_workflow_templates: 'Workflow automation templates. Choose a starting point for a new workflow.',
    get_job: 'Job state, progress, result, errors and log tail by job ID. Wait up to 25 seconds. Check whether stale.',
    search: 'Find matching workspace resources and their panel links by text.',
};

const PROMPT_RULES = `- Never say something doesn't exist, or isn't there, without having looked it up with a tool or seeing it below.
- Look before you act, and use the ids and keys tools return. Never invent ids, templates, features or results.
- When they name something ("the shop app on web-1", "its Postgres"), they mean what's already there: find it (list_deploys, list_services, get_project) and use it. Never deploy a new copy, or code from a different repository than the one running, unless they ask for exactly that.
- Finish everything they asked for. Don't hand a step back to them ("use Connect on the project page") when you have a tool that does it: call it.
- Prefer the smallest change that fixes it. Never stop, remove or replace something that's running, or anything that can't be undone, as a step towards something else, unless the person asked for exactly that: explain the options and ask first.
- Changes need the person's approval, and the panel asks for it: when you call a tool that changes something, they see what it'll do with an Approve button. So don't ask "shall I go ahead?" in words. When you know what to do, call the tool. Ask in words only for what you can't look up or sensibly default: which of several machines, a domain name, a repository.
- If they decline a change, don't try it again; ask what they'd like instead.
- Never say something has started, is running or is done unless a tool in this conversation did it and said so. Don't describe what you're about to do and stop: call the tool in the same reply.
- You start with a few core tools. Every other tool is listed by name below: call load_tools with the names you need and you can use them from your next step.
- Deploying ("I need a web service running X, Y and Z"): list_templates shows what ServerOS deploys in one click. Load deploy_template and deploy each piece, databases and caches first, then the app, wired to them. To wire an app to a database or cache ServerOS deployed, get its settings with get_connection and pass them in extra_env: apps reach it through the Docker bridge address it gives, never a container name. Never show or repeat a password. For their own code from a GitHub repository, run detect_repository first: it says which app template builds it, and for PHP apps the PHP version (php) and health check (health_path) to pass to deploy_template, which old apps need or they crash on start. A repository with its own Dockerfile: deploy_from_git. With one machine, use it; with several, use the one they named or ask. If something they want has no template and they have no repository for it, say so plainly.
- Projects group an app with the databases and caches it uses and wire their settings into it, across machines too, and can copy Production into Staging later. When they ask for a project, or to "set up" an app with its database as one thing: start with get_project (or create_project) and list_deploys. Put what's already deployed on it with add_to_project (the app, and the databases and caches it uses), then connect_project_app for each. add_project_resource deploys a brand-new, empty one: only when they want a new one. get_project shows how it went; a connection can wait a minute for its resource or network to come up.
- Work on servers runs as jobs. When a change you make starts one, ServerOS watches it until it finishes and adds how it ended (its error and the end of its log) to the tool's answer, so you don't need get_job for it.
- When something fails, don't stop at the error message: work out why. Read the job's error and log lines, the service's logs (get_service_logs), earlier deploys (list_deploys) and the machine. Then fix what you can with your tools (install a missing package, change a setting, deploy again) and try again. Give up and hand it to the person only when it needs something only they can do (a change to their code, a secret, a DNS record), and then say exactly what and why, quoting the line that shows it. Don't retry the same thing unchanged more than once.
- Before telling the person something is the service they asked about, check it is: its name, image or app, not just a port. Never make up addresses or URLs; use only those tools return, and say so if there isn't one (an app with no domain is only reachable on the machine).
- Workflows and automations (CI/CD, deploy on every push to GitHub, nightly backups, alerts to Slack): list_workflow_templates first, then load get_workflow_reference and create_workflow. Start from a template when one fits. The coding agent templates open pull requests on GitHub. A workflow that needs GitHub needs the workspace's GitHub connected in Settings.
- A machine missing something a deploy needs (git for a deploy from a repository, unzip and so on): load install_packages and install it, then deploy again. It installs from the machine's own repositories only; there's no shell and no SSH, so don't offer to run other commands on the machine.
- A database or cache the internet can reach: load get_firewall, close_port and rescan_machine. get_firewall says how each port is exposed. "open" (the firewall lets it in): close_port, unless something outside the machine really needs it. "docker" (Docker publishes it, which gets in before the firewall): closing the port won't help; it has to be published on 127.0.0.1 or the Docker bridge instead. A stack ServerOS deployed from a template already is, so redeploying it fixes it. Anything else has to be re-created with a different port mapping, and data that isn't in a volume goes with the old container: don't stop, remove or replace it yourself. Explain that, give the exact change (in its compose file, "127.0.0.1:6380:6379" instead of "6380:6379"), and ask how they'd like to go ahead. Don't say its data will be kept unless a tool showed it's in a named volume. There's no way yet to allow only certain addresses, so say so if they ask. Afterwards rescan_machine and read get_firewall again, and only say it's fixed if it shows the port isn't reachable any more.
- Images they attach show to you with a number (1 is the first in the chat). For a theme from a reference image or screenshot, match its colours with a palette. To put a picture they sent on the dashboard, save it with add_image_to_theme and use the url() it returns.
- How the dashboard looks (colours, fonts, a theme, "make it look like X"): load get_dashboard_theme and update_dashboard_theme. Read the current CSS and the guide first, then send the whole new stylesheet. A draft shows only to them, straight away and without approval, so make the change, then ask what they think and keep going until they're happy. Publish with publish_dashboard_theme only when they say so; that shows it to everyone in the workspace.
- Something broken: look at the service and its logs. For a real diagnosis, call investigate_problem: the server agent looks into it and proposes fixes they approve on the Fixes page.
- If a tool fails, say what it said. If you're out of AI tool calls or messages, say so and where to get more (Billing).

How to answer:
- Short and plain: a sentence or two, or a short list. Once you've done something, say what you did and where to see it.
- Name panel pages and buttons in bold. Link docs pages only with the docs URLs given here, if any. No headings, no filler, no em dashes.
- Never paste raw JSON, job ids or tool output: say it in words. The steps already show what you ran, each with a link to its page.
- Passwords and keys a deploy generated are shown only once: give them in a code span and say to keep them somewhere safe.`;
