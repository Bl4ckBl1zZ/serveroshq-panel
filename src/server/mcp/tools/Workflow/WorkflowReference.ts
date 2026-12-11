/**
 * App\Mcp\Tools\Workflow\WorkflowReference: how workflows are built, for get_workflow_reference:
 * the graph format, every trigger event, step kind and If condition with their rules, the
 * placeholders and the limits. Every string matches the PHP.
 */
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import { N8nStep } from '@/server/support/Integrations/N8n/N8nStep';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { ReleaseSpec } from '@/server/support/Workflows/ReleaseSpec';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps, type Graph } from '@/server/support/Workflows/WorkflowSteps';
import { WorkflowText } from '@/server/support/Workflows/WorkflowText';

type RuleSpec = Record<string, unknown>;

function rule(type: string, description: string, required = false, values: unknown[] | null = null, fallback: unknown = null, min: number | null = null, max: number | null = null): RuleSpec {
    return Object.fromEntries(
        Object.entries({ type, required, values, default: fallback, min, max, description }).filter(([, v]) => v !== null),
    );
}

export class WorkflowReference {
    static readonly phpClass = 'App\\Mcp\\Tools\\Workflow\\WorkflowReference';

    static readonly MACHINE_EVENTS = ['deploy.finished', 'service.down', 'service.crash_loop', 'machine.offline', 'machine.disk_full', 'backup.failed'];

    static readonly SERVICE_EVENTS = ['service.down', 'service.crash_loop'];

    static readonly DEPLOY_EVENTS = ['deploy.finished'];

    static readonly MACHINE_STEPS = ['redeploy', 'release', 'restart', 'start', 'stop', 'command', 'agent', 'backup'];

    static readonly EVENT_WORDS: Record<string, [string, string]> = {
        manual: ['Run by hand', 'Starts when someone presses Run.'],
        schedule: ['On a schedule', 'Every hour, day or week.'],
        webhook: ['Webhook', 'When something POSTs to its URL, like your CI.'],
        'git.push': ['Push to GitHub', 'When someone pushes to a branch.'],
        'deploy.finished': ['A deploy finishes', 'After a deploy succeeds or fails.'],
        'service.down': ['A service stops', 'When a running service stops on its own.'],
        'service.crash_loop': ['A service keeps restarting', 'Three restarts within 15 minutes.'],
        'monitor.down': ['A monitor goes down', 'After two failed checks in a row.'],
        'monitor.up': ['A monitor is back up', 'The first passing check after it was down.'],
        'machine.offline': ['A machine stops reporting', 'Quiet for five minutes.'],
        'machine.disk_full': ['A disk is nearly full', 'Reaches 90%.'],
        'backup.failed': ['A backup fails', 'Any backup that doesn’t finish.'],
    };

    static readonly STEP_WORDS: Record<string, [string, string, string]> = {
        trigger: ['What starts the workflow.', 'Run it yourself', 'Starts when you press Run.'],
        redeploy: ['Deploys an app again: the commit a push brought, or its last deploy.', 'Redeploy the app', 'Rebuilds it, with the pushed code after a push.'],
        release: ['Releases an app that runs on the machine, like a Laravel app, from GitHub.', 'Release the app', 'Checks out the commit and runs its steps.'],
        restart: ['Restarts a service ServerOS manages.', 'Restart a service', 'Stops it and starts it again.'],
        start: ['Starts a stopped service.', 'Start a service', 'Starts it if it isn’t running.'],
        stop: ['Stops a service.', 'Stop a service', 'Stops it until something starts it.'],
        command: ['Runs a shell command inside a container.', 'Run a command', 'Inside a container, like a migration.'],
        agent: ['Runs a coding agent (Claude Code or Codex) in a container on the machine; it can open a pull request.', 'Run an agent', 'Looks into it, and opens a pull request.'],
        backup: ['Backs up a machine to its destination now.', 'Back up a machine', 'Every service ServerOS manages on it.'],
        copy_data: ['Copies the data into an environment’s databases from the one it was made from.', 'Copy data into Staging', 'Replaces its databases’ data with fresh data.'],
        promote: ['Deploys an environment’s apps at the code their copies run.', 'Promote to Production', 'Same code, each app’s own settings.'],
        check_monitor: ['Waits until a monitor passes, or gives up.', 'Check the site is up', 'Keeps checking for up to 5 minutes.'],
        http: ['Sends a request to any public URL.', 'Call a URL', 'Slack, Discord, your own API.'],
        n8n: ['Starts an n8n workflow through its Webhook trigger, with what happened, and can wait for its answer.', 'Run an n8n workflow', 'Sends what happened to its webhook.'],
        alert: ['Sends to the workspace’s alert channels.', 'Tell the team', 'To your alert email and webhook.'],
        wait: ['Pauses the run for a while.', 'Wait 2 minutes', 'Pauses before the next step.'],
        branch: ['Takes one path or the other.', 'Check something', 'Goes left when true, right when false.'],
    };

    static readonly CONDITION_WORDS: Record<string, string> = {
        trigger_field: 'A field the trigger sent',
        monitor_up: 'A monitor is up',
        service_running: 'A service is running',
        disk_below: 'A disk is below a level',
        time_between: 'The time is between',
        n8n_field: 'A field n8n sent back',
    };

    static readonly PLACEHOLDERS: Record<string, string> = {
        '{{workflow}}': 'The workflow’s name.',
        '{{trigger}}': 'What started the run, in words (“shop stopped”, “Run by Sam”, “On schedule”).',
        '{{machine}}': 'The machine the trigger was about (empty if none).',
        '{{service}}': 'The service or app the trigger was about (empty if none).',
        '{{run_url}}': 'A link to this run in the dashboard.',
        '{{data.<field>}}':
            'Any field the trigger carried, by dot path: {{data.ref}} and {{data.commit}} from a webhook’s JSON, {{data.outcome}} of a deploy, {{data.cause}} of a stop. Unknown fields become empty.',
        '{{agent.summary}}': 'What the last agent step that finished said it found and did (empty if none has).',
        '{{agent.pr}}': 'The pull request that agent opened (empty if none).',
        '{{n8n.<field>}}':
            'A field of what the last n8n step that finished got back from n8n (its answer, or what it sent to the callback URL), by dot path. {{n8n}} is all of it as JSON.',
    };

    static label(event: string): string {
        return WorkflowReference.EVENT_WORDS[event]?.[0] ?? event;
    }

    static ruleNames(kind: string, rules: Record<string, unknown> = {}): string[] {
        switch (kind) {
            case 'trigger':
                return ['event', ...Object.keys(WorkflowReference.eventFilters(String(rules.event ?? 'manual')))];
            case 'branch':
                return ['condition', ...Object.keys(WorkflowReference.conditionRules(String(rules.condition ?? '')))];
            default:
                return Object.keys(WorkflowReference.stepRules(kind));
        }
    }

    static all(): Record<string, unknown> {
        return {
            graph: {
                shape: '{"nodes": [node, ...], "edges": [edge, ...]}. update_workflow replaces the whole graph, so send every node and edge you want to keep (get_workflow returns the current graph in this shape).',
                node: {
                    id: 'Your choice: letters, digits, “-” and “_”, up to 64, unique in the graph. Edges refer to it.',
                    kind: 'One of: ' + Object.keys(WorkflowSteps.PORTS).join(', ') + '.',
                    title: 'What the step is called on the canvas (up to 80 characters). Left out: the kind’s default, as the editor gives a new step.',
                    description: 'A line under the title (up to 280). Left out: the kind’s default.',
                    rules:
                        'The step’s settings, as listed under kinds: names of lowercase letters and “_”, values that are strings, numbers, booleans or null (no lists or objects). Strings up to 300 characters; body, command and message up to 2000; an agent’s prompt up to ' +
                        AgentSpec.MAX_PROMPT +
                        '.',
                    'x, y': 'Where it sits on the canvas, in pixels (the node’s left edge and top; nodes are 400 wide). Optional: nodes without both are laid out under the trigger, 200 apart.',
                },
                edge: {
                    source: 'The id of the step it leaves.',
                    port: 'Which way out of the source: one of the source kind’s ports (default “out”).',
                    target: 'The id of the step it leads to. Never the trigger, never the source itself.',
                    id: 'Optional; made up if left out.',
                },
                howRunsGo: [
                    'A run starts at the trigger and follows the edges out of each step by how it ended: “out” when it worked, “failed” when it didn’t, “true” or “false” from an If.',
                    'Several edges from one port run their targets one after another, all in the same run. Each step runs at most once per run, so an edge back to an earlier step does nothing.',
                    'A step that fails with nothing on its “failed” port fails the run (an alert to the team when it wasn’t run by hand); with something there, the run carries on that way.',
                    'Steps nothing leads to never run.',
                    'Machine work (restart, deploy, command, agent, backup, copy_data, promote) runs as whoever last saved the workflow, with their permissions; their save makes it so.',
                ],
            },
            events: WorkflowSteps.EVENTS.map((event: string) => ({
                event,
                label: WorkflowReference.EVENT_WORDS[event][0],
                description: WorkflowReference.EVENT_WORDS[event][1],
                filters: WorkflowReference.eventFilters(event),
                carries: WorkflowReference.eventData(event),
                machineFromTrigger: WorkflowReference.MACHINE_EVENTS.includes(event),
                serviceFromTrigger: WorkflowReference.SERVICE_EVENTS.includes(event) ? 'key' : WorkflowReference.DEPLOY_EVENTS.includes(event) ? 'deploy' : null,
            })),
            kinds: Object.keys(WorkflowSteps.PORTS).map((kind) => ({
                kind,
                label: WorkflowText.kindLabel(kind),
                does: WorkflowReference.STEP_WORDS[kind][0],
                ports: WorkflowSteps.PORTS[kind],
                rules:
                    kind === 'trigger'
                        ? { event: rule('string', 'What starts the workflow; its filters are listed under events.', true, [...WorkflowSteps.EVENTS], 'manual') }
                        : kind === 'branch'
                          ? { condition: rule('string', 'What to check; the rest of its rules depend on it (see conditions).', true, [...WorkflowSteps.CONDITIONS]) }
                          : WorkflowReference.stepRules(kind),
                note: WorkflowReference.stepNote(kind),
            })),
            conditions: WorkflowSteps.CONDITIONS.map((condition) => ({
                condition,
                label: WorkflowReference.CONDITION_WORDS[condition],
                rules: WorkflowReference.conditionRules(condition),
                true: WorkflowReference.conditionTrue(condition),
            })),
            specialValues: {
                [WorkflowSteps.FROM_TRIGGER]:
                    'In machine_id: the machine the trigger was about (triggers with machineFromTrigger). In service: the service from the trigger, by key for restart/start/stop/command/If (service.down, service.crash_loop), or the deployed app’s name for redeploy (deploy.finished). A run by hand pretends the trigger was about its filtered machine and service, or the first machine.',
                [WorkflowSteps.ALL_MACHINES]:
                    'In a backup step’s machine_id only: every machine in the workspace. Machines that are offline or have nothing to back up are skipped and noted; the step fails only if none could start, or one of them fails.',
            },
            placeholders: {
                values: WorkflowReference.PLACEHOLDERS,
                usedIn: 'An alert’s subject and message, an HTTP request’s url (URL-encoded) and body, a command, and an agent’s prompt.',
            },
            limits: {
                nodes: WorkflowSteps.MAX_NODES,
                edges: WorkflowSteps.MAX_EDGES,
                stepsPerRun: WorkflowEngine.MAX_STEPS,
                workflowsPerWorkspace: 100,
                runsPerHour: Workflow.RUNS_PER_HOUR,
                secondsBetweenEventRuns: Workflow.COOLDOWN_SECONDS,
                serverJobMinutes: WorkflowEngine.JOB_TIMEOUT_MINUTES,
                alertEmails: WorkflowSteps.MAX_EMAILS,
                runsKeptDays: WorkflowRun.KEEP_DAYS,
                note:
                    'Event triggers don’t fire for a machine in maintenance or a muted monitor, and one workflow starts from events at most once every ' +
                    Workflow.COOLDOWN_SECONDS +
                    ' seconds, so a step that restarts what the trigger watches can’t loop.',
            },
            turningOn:
                'A workflow runs on its own only when enabled, and it can be enabled (or run by hand) only when get_workflow lists no problems. Workflows need a plan that includes them. Saving one with a command or agent step needs two-factor authentication on, and through MCP a connection allowed to run commands.',
            example: WorkflowReference.example(),
        };
    }

    static example(): { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] } {
        return {
            nodes: [
                { id: 'trigger', kind: 'trigger', title: 'When an app stops', rules: { event: 'service.down' } },
                { id: 'start', kind: 'start', title: 'Start it again', rules: { machine_id: WorkflowSteps.FROM_TRIGGER, service: WorkflowSteps.FROM_TRIGGER } },
                { id: 'wait', kind: 'wait', title: 'Give it two minutes', rules: { minutes: 2 } },
                { id: 'still_up', kind: 'branch', title: 'Is it still running?', rules: { condition: 'service_running', machine_id: WorkflowSteps.FROM_TRIGGER, service: WorkflowSteps.FROM_TRIGGER } },
                { id: 'tell', kind: 'alert', title: 'Tell the team', rules: { subject: '{{service}} won’t stay up on {{machine}}', message: 'Restarting didn’t help. {{run_url}}', tone: 'bad' } },
            ],
            edges: [
                { source: 'trigger', port: 'out', target: 'start' },
                { source: 'start', port: 'out', target: 'wait' },
                { source: 'start', port: 'failed', target: 'tell' },
                { source: 'wait', port: 'out', target: 'still_up' },
                { source: 'still_up', port: 'false', target: 'tell' },
            ],
        };
    }

    static eventFilters(event: string): Record<string, RuleSpec> {
        const machine = rule('integer', 'Only this machine (its id). Leave out for any machine.');

        switch (event) {
            case 'schedule':
                return {
                    every: rule('string', 'How often.', true, ['hour', 'day', 'week']),
                    at: rule('string', '“HH:MM”, UTC. Every hour: only the minutes count (“00:15” is a quarter past each hour).', false, null, '03:00'),
                    weekday: rule('integer', 'Every week: 1 is Monday … 7 is Sunday.', false, [1, 2, 3, 4, 5, 6, 7], 1),
                };
            case 'git.push':
                return {
                    repo: rule('string', 'The repository, as owner/name. Its owner must be connected to the workspace through ServerOS’s GitHub App (Settings → General); pushes arrive from there.', true),
                    branch: rule('string', 'Only pushes to this branch.', false, null, 'main'),
                };
            case 'deploy.finished':
                return {
                    machine_id: machine,
                    service: rule('string', 'Only deploys of this app, by its deploy name (choices.machines[].deploys). Leave out for any.'),
                    outcome: rule('string', 'Which deploys.', false, ['any', 'succeeded', 'failed'], 'any'),
                };
            case 'service.down':
            case 'service.crash_loop':
                return {
                    machine_id: machine,
                    service: rule('string', 'Only this service: its key (like docker:4f2a… or systemd:nginx.service) or its name. Leave out for any.'),
                };
            case 'monitor.down':
            case 'monitor.up':
                return {
                    monitor_id: rule('integer', 'Only this monitor (its id). Leave out for any.'),
                };
            case 'machine.offline':
            case 'machine.disk_full':
            case 'backup.failed':
                return {
                    machine_id: machine,
                };
            default:
                return {};
        }
    }

    private static eventData(event: string): string[] {
        switch (event) {
            case 'manual':
                return ['test (true)', 'machine_id', 'machine', 'service_key', 'service: a run by hand pretends to be about the first machine and service'];
            case 'schedule':
                return [];
            case 'webhook':
                return [
                    'Whatever JSON was POSTed (its top-level fields, up to 50): {{data.ref}}, say. The URL is secret: it’s shown on the workflow in the dashboard, made when a webhook workflow is first saved or created.',
                ];
            case 'git.push':
                return ['repo (owner/name)', 'branch', 'commit (the full SHA pushed)', 'message (its first line)', 'pusher', 'url'];
            case 'deploy.finished':
                return ['machine_id', 'machine', 'service (the app’s deploy name)', 'outcome (succeeded or failed)', 'job_id'];
            case 'service.down':
            case 'service.crash_loop':
                return ['machine_id', 'machine', 'service_key', 'service (its name)', 'cause'];
            case 'monitor.down':
            case 'monitor.up':
                return ['monitor_id', 'monitor', 'cause'];
            case 'machine.offline':
            case 'machine.disk_full':
                return ['machine_id', 'machine'];
            case 'backup.failed':
                return ['machine_id', 'machine', 'service', 'cause'];
            default:
                return [];
        }
    }

    private static stepRules(kind: string): Record<string, RuleSpec> {
        const machine = (all = false) =>
            rule(
                'string|integer',
                'The machine: its id' +
                    ', or “@trigger” for the machine the trigger was about (triggers: ' +
                    WorkflowReference.MACHINE_EVENTS.join(', ') +
                    ')' +
                    (all ? ', or “@all” for every machine' : '') +
                    '.',
                true,
            );
        const service = (which: string) => rule('string', which, true);

        switch (kind) {
            case 'redeploy':
                return {
                    machine_id: machine(),
                    service: service(
                        'The app to redeploy, by its deploy name (choices.machines[].deploys: it must have been deployed to that machine once), or “@trigger” with a deploy.finished trigger. Its last deploy runs again (the last that worked, if any). When a Push to GitHub trigger for the app’s own repository started the run, the pushed commit is deployed instead, with the same domain and settings.',
                    ),
                };
            case 'release':
                return {
                    machine_id: machine(),
                    service: service(
                        'The managed service the app runs under (a systemd: key from choices.machines[].services[], like systemd:php8.4-fpm.service). The folder must be one ServerOS looks after because of it.',
                    ),
                    path: rule('string', 'The app’s folder on the machine, an existing git checkout, like /var/www/app.', true),
                    user: rule('string', 'Who the checkout and commands run as. Never root.', false, null, 'www-data'),
                    repo: rule('string', 'The GitHub repository, as owner/name.', true),
                    branch: rule('string', 'Released when the trigger didn’t push this repository and branch: its latest commit.', false, null, 'main'),
                    steps: rule(
                        'string',
                        'The commands, as a JSON list of {"run": "composer install …", "again": true}, up to ' +
                            ReleaseSpec.MAX_STEPS +
                            ', run in order in the folder after the checkout. again: run it once more on the old commit when a failed release is put back (true for installs and caches, false for migrations).',
                    ),
                    mode: rule(
                        'string',
                        'How it goes live. atomic: built in its own folder beside the app (<path>-releases/), then the app’s folder, a link from the first atomic release on, switches to it in one step; a failed build changes nothing, a failed reload or health check switches straight back, and a run’s release can be rolled back to the one before it. in_place: the checkout is updated where it is, and a failure checks the last commit out again.',
                        false,
                        [...ReleaseSpec.MODES],
                        'in_place',
                    ),
                    reload: rule('string', 'Managed services to reload once it’s live, one per line or comma separated: PHP-FPM, so it serves the new code.'),
                    restart: rule('string', 'Managed services to restart once it’s live, one per line or comma separated: queue workers and the scheduler, so they run the new code.'),
                    shared: rule('string', 'Atomic: paths inside the app every release shares rather than ships, one per line.', false, null, '.env\nstorage'),
                    trim: rule('string', 'Atomic: paths removed from kept releases that aren’t live, to save disk (node_modules once assets are built). Empty for none.'),
                    keep: rule('integer', 'Atomic: how many releases to keep for rolling back to.', false, null, 3, 1, ReleaseSpec.MAX_KEEP),
                    health_url: rule('string', 'An https:// address that must answer 2xx after the release, or the last commit goes back.'),
                    discard_changes: rule('boolean', 'Throw away edits made on the machine to tracked files. Off, such edits stop the release.', false, null, false),
                };
            case 'restart':
            case 'start':
            case 'stop':
                return {
                    machine_id: machine(),
                    service: service(
                        'The service’s key (choices.machines[].services[].key, like docker:4f2a… or systemd:nginx.service), which must be managed by ServerOS; or “@trigger” with a service.down or service.crash_loop trigger.',
                    ),
                };
            case 'command':
                return {
                    machine_id: machine(),
                    service: service('A managed container’s key (docker:…; container and managed true in choices), or “@trigger” with a service.down or service.crash_loop trigger.'),
                    command: rule(
                        'string',
                        'The shell command, up to 2000 characters, placeholders allowed: each reaches the shell as a variable, so this shell never runs a value as a command. Don’t put one inside sh -c, eval or another interpreter’s code, which would. Runs inside the container, as whoever last saved the workflow, for up to 300 seconds; the step fails (leaves by failed) if the command exits with anything but 0, or the machine reports it failed.',
                        true,
                    ),
                };
            case 'agent':
                return {
                    machine_id: machine(),
                    service: service(
                        'The container the agent runs in (a docker: key, container and managed true in choices), usually one deployed from the Coding agent template, which has Claude Code, Codex, git and Node, and the API keys as its settings.',
                    ),
                    agent: rule('string', 'Which agent: claude (Claude Code, needs ANTHROPIC_API_KEY on the container) or codex (needs OPENAI_API_KEY).', false, Object.keys(AgentSpec.AGENTS), 'claude'),
                    prompt: rule(
                        'string',
                        'What the agent should do, up to ' +
                            AgentSpec.MAX_PROMPT +
                            ' characters, placeholders allowed. ServerOS adds what started the run (the trigger’s summary and data) and asks it to end with a summary for the team.',
                        true,
                    ),
                    repo: rule(
                        'string',
                        'A GitHub repository to work in, as owner/name: it’s cloned fresh for the run (through the workspace’s GitHub App, or the container’s GH_TOKEN). Empty for none.',
                    ),
                    branch: rule('string', 'The branch to check out, and the pull request’s base.', false, null, 'main'),
                    pull_request: rule(
                        'boolean',
                        'Push what the agent changed to a new branch (serveros/agent-<run>-<step>) and open a pull request with its summary. Needs repo. The agent never sees the token; nothing is merged.',
                        false,
                        null,
                        false,
                    ),
                    pr_title: rule('string', 'The pull request’s title. Empty: “<workflow>: changes from the agent”.'),
                    model: rule('string', 'The model, passed to the agent as is (sonnet, opus or haiku for Claude Code; gpt-5-codex for Codex). Empty: the agent’s default.'),
                    setup: rule('string', 'A shell command run in the checkout before the agent starts, like npm ci. The step fails if it does. Needs repo.'),
                    check: rule(
                        'string',
                        'A shell command that must pass after the agent’s change, like npm test. The agent is asked to make it pass; ServerOS runs it again and opens no pull request if it fails. Needs repo.',
                    ),
                    minutes: rule('integer', 'How long the agent may work before it’s stopped.', false, null, AgentSpec.DEFAULT_MINUTES, AgentSpec.MIN_MINUTES, AgentSpec.MAX_MINUTES),
                    allow_hosts: rule(
                        'string',
                        'More hosts the agent may reach, separated by commas, like api.example.com or *.example.com. On an up-to-date daemon each run gets a fresh container that reaches only its model’s API, GitHub, the common package registries and these.',
                    ),
                };
            case 'backup':
                return {
                    machine_id: machine(true),
                };
            case 'copy_data':
                return {
                    project: rule('integer', 'The project (its id, choices.projects[].id).', true),
                    environment: rule(
                        'integer',
                        'The environment to copy data into (choices.projects[].environments[].id): a copy, one whose source is set. Its PostgreSQL, MySQL, MariaDB and MongoDB databases are filled from the environment it was made from, replacing what’s there; nothing is ever written to the source.',
                        true,
                    ),
                };
            case 'promote':
                return {
                    project: rule('integer', 'The project (its id, choices.projects[].id).', true),
                    from: rule('integer', 'The environment whose apps’ code goes out, like Staging (choices.projects[].environments[].id).', true),
                    to: rule(
                        'integer',
                        'The environment whose apps get it, like Production. Each app there that has a copy in from is deployed at that copy’s code, keeping its own settings, domain and data.',
                        true,
                    ),
                };
            case 'check_monitor':
                return {
                    monitor_id: rule('integer', 'The monitor to check (its id).', true),
                    timeout: rule('integer', 'Minutes to keep checking (every 30 seconds) before it fails. The dashboard offers 1, 2, 5, 10, 15 and 30.', false, null, 5, 1, 30),
                };
            case 'http':
                return {
                    method: rule('string', 'The method.', false, ['GET', 'POST', 'PUT'], 'POST'),
                    url: rule('string', 'A public http(s) URL, placeholders allowed (URL-encoded). Private and internal addresses are refused when it runs; redirects aren’t followed; it waits 15 seconds.', true),
                    body: rule(
                        'string',
                        'What to send (not with GET), up to 2000 characters, placeholders allowed: sent as JSON if it is valid JSON, as text otherwise. Empty: {"workflow", "run", "trigger"} as JSON.',
                    ),
                };
            case 'n8n':
                return {
                    integration: rule('integer', 'The connected n8n account (its id, choices.n8n[].id).', true),
                    workflow: rule(
                        'string',
                        'The n8n workflow’s id. It must start with a Webhook trigger whose HTTP method takes a body (POST, PUT or PATCH), with a fixed path and no authentication, and it must be on in n8n.',
                        true,
                    ),
                    node: rule('string', 'The Webhook node’s name, when the workflow has more than one. Empty: the first one that’s on.'),
                    wait: rule(
                        'string',
                        'no: go on as soon as n8n takes it. answer: wait up to ' +
                            N8nStep.ANSWER_SECONDS +
                            ' seconds for its answer (set the webhook to respond when the last node finishes, or with a Respond to Webhook node). callback: send a callback_url and wait until the n8n workflow POSTs JSON to it (an "error" field fails the step).',
                        false,
                        [...N8nStep.WAITS],
                        'no',
                    ),
                    minutes: rule('integer', 'With wait “callback”: how long to wait for it.', false, null, 30, 1, N8nStep.MAX_CALLBACK_MINUTES),
                    body: rule(
                        'string',
                        'Extra input, a JSON object up to 2000 characters, placeholders allowed. Sent as “input”, next to the event, summary, workspace, workflow, trigger data, machine, service and monitor.',
                    ),
                };
            case 'alert':
                return {
                    subject: rule('string', 'What the alert says, placeholders allowed.', true),
                    message: rule('string', 'More detail, up to 2000 characters, placeholders allowed.'),
                    tone: rule('string', 'A problem, or good news.', false, ['bad', 'good'], 'bad'),
                    to: rule('string', 'The team (the workspace’s alert email and webhook, as alert settings say), specific people, or both.', false, [...WorkflowSteps.ALERT_TO], 'team'),
                    emails: rule('string', 'With to “emails” or “both”: up to ' + WorkflowSteps.MAX_EMAILS + ' addresses, separated by commas.'),
                };
            case 'wait':
                return {
                    minutes: rule('integer', 'How long to pause. The dashboard offers 1, 2, 5, 10, 15, 30, 60, 120, 360, 720 and 1440.', true, null, 2, 1, 1440),
                };
            default:
                return {};
        }
    }

    private static conditionRules(condition: string): Record<string, RuleSpec> {
        const machine = rule('string|integer', 'The machine: its id, or “@trigger” for the machine the trigger was about.', true);

        switch (condition) {
            case 'trigger_field':
                return {
                    field: rule('string', 'A field the trigger carried, by dot path (“ref”, “outcome”, “payload.branch”).', true),
                    value: rule('string', 'What it must equal, compared as text exactly.'),
                };
            case 'monitor_up':
                return {
                    monitor_id: rule('integer', 'The monitor (its id).', true),
                };
            case 'service_running':
                return {
                    machine_id: machine,
                    service: rule('string', 'A service key from the machine’s scan (managed or not), or “@trigger” with a service.down or service.crash_loop trigger.', true),
                };
            case 'disk_below':
                return {
                    machine_id: machine,
                    percent: rule('integer', 'The level. The dashboard offers 50, 70, 80, 85, 90 and 95.', false, null, 85),
                };
            case 'n8n_field':
                return {
                    field: rule('string', 'A field of what the last n8n step got back, by dot path (“restart”, “result.ok”).', true),
                    value: rule('string', 'What it must equal, compared as text exactly.'),
                };
            case 'time_between':
                return {
                    from: rule('string', '“HH:MM”, UTC.', false, null, '09:00'),
                    to: rule('string', '“HH:MM”, UTC. Earlier than from means across midnight.', false, null, '17:00'),
                };
            default:
                return {};
        }
    }

    private static conditionTrue(condition: string): string {
        switch (condition) {
            case 'trigger_field':
                return 'The field equals value.';
            case 'monitor_up':
                return 'The monitor’s status is up.';
            case 'service_running':
                return 'The service is running in the machine’s latest scan.';
            case 'disk_below':
                return 'The machine’s fullest disk is under percent.';
            case 'time_between':
                return 'Now (UTC) is from or later and before to.';
            case 'n8n_field':
                return 'The field n8n sent back equals value.';
            default:
                return '';
        }
    }

    private static stepNote(kind: string): string | null {
        switch (kind) {
            case 'trigger':
                return 'Exactly one per workflow; nothing can lead into it.';
            case 'command':
                return 'Saving a workflow with a command needs two-factor authentication on, and a connection allowed to run commands.';
            case 'agent':
                return 'Like a command step it needs two-factor authentication on. Leaves by “failed” when the agent can’t start (no API key, not installed), errors, runs out of time, or its pull request can’t be opened. Later steps can say {{agent.summary}} and {{agent.pr}}.';
            case 'release':
                return 'Like a command step it needs two-factor authentication on. Leaves by “failed” when any command, the reload or the health check fails; the machine has then put the last commit back.';
            case 'check_monitor':
                return 'Runs the monitor’s check now, then every 30 seconds until it passes (out) or the time is up (failed). A paused monitor fails it.';
            case 'copy_data':
                return 'Waits for every copy that started, up to 70 minutes; leaves by “failed” if one fails or none could start (the machines aren’t on the project’s network yet, say). Databases still waiting are copied when they’re ready.';
            case 'promote':
                return 'Waits for every deploy; leaves by “failed” if one fails its health check (the live version keeps running). With nothing to promote it leaves by “out” at once.';
            case 'n8n':
                return 'Leaves by “failed” when the n8n workflow is off or gone, its webhook can’t be used, n8n answers with an error, or it doesn’t answer or call back in time. Later steps can say {{n8n.field}}.';
            case 'alert':
                return 'Never fails unless emailing the specific people fails.';
            case 'wait':
                return 'The run picks up again within a minute of the time.';
            case 'branch':
                return 'Never fails: it leaves by “true” or “false”.';
            default:
                return null;
        }
    }
}

export type { Graph };
