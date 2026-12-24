/**
 * The console kernel: the command registry and the runner (Artisan facade).
 *
 *   const { exitCode, output } = await artisan('monitors:run --prune');
 *   await Artisan.call('install:ping', { '--show': true }); Artisan.output();
 *
 *   // tests ($this->artisan(...)->expectsOutput(...)->assertSuccessful())
 *   await artisan('daemon:sync-releases').expectsOutputToContain('Copied').assertSuccessful();
 *
 * Commands resolve by convention: manifest entry `App\Console\Commands\GrantAdmin` ->
 * `commandModules.GrantAdmin` -> `./commands/GrantAdmin.ts` (see Command.ts for the module
 * shape). TO ADD A COMMAND: create the file and add ONE line to `commandModules` below.
 * A missing line/module or a `notPorted(...)` handle means "not ported": running it throws
 * CommandNotPortedException (the scheduler reports and skips it).
 */
import { AssertionError } from 'node:assert';
import { runScoped } from '@/server/context';
import { isNotPorted } from '@/server/http/types';
import {
    BufferedOutput,
    CommandContext,
    CommandFailedException,
    parseInput,
    parseSignature,
    renderTable,
    type CommandInput,
    type CommandModule,
    type Interaction,
} from './Command';
import { commandManifest, type CommandManifestEntry } from './commandManifest';
import { frameworkCommands } from './framework';
import { closureCommands } from './closures';
import { currentExtensions } from '@/server/support/Extensions/bridge';

/**
 * Basename -> module. ONE LINE PER PORTED COMMAND, e.g.
 *   GrantAdmin: () => import('./commands/GrantAdmin'),
 */
export const commandModules: Record<string, () => Promise<Partial<CommandModule>>> = {
    DaemonCa: () => import('./commands/DaemonCa'),
    TickWorkflows: () => import('./commands/TickWorkflows'),
    DispatchAgents: () => import('./commands/DispatchAgents'),
    DevAgents: () => import('./commands/DevAgents'),
    PushDaemonUpdate: () => import('./commands/PushDaemonUpdate'),
    RegisterDaemonRelease: () => import('./commands/RegisterDaemonRelease'),
    SyncDaemonReleases: () => import('./commands/SyncDaemonReleases'),
    DevDaemon: () => import('./commands/DevDaemon'),
    DevNode: () => import('./commands/DevNode'),
    RollUpTraffic: () => import('./commands/RollUpTraffic'),
    CloseStaleViewAs: () => import('./commands/CloseStaleViewAs'),
    RecheckEmailDomains: () => import('./commands/RecheckEmailDomains'),
    CheckDomains: () => import('./commands/CheckDomains'),
    GrantAdmin: () => import('./commands/GrantAdmin'),
    CheckReservedSlugs: () => import('./commands/CheckReservedSlugs'),
    EndPlanGrace: () => import('./commands/EndPlanGrace'),
    ExpireManualPlans: () => import('./commands/ExpireManualPlans'),
    SweepIntegrationIncidents: () => import('./commands/SweepIntegrationIncidents'),
    CheckDueUpdates: () => import('./commands/CheckDueUpdates'),
    MaintenanceTick: () => import('./commands/MaintenanceTick'),
    EndSshAccess: () => import('./commands/EndSshAccess'),
    TickRollouts: () => import('./commands/TickRollouts'),
    WatchMachines: () => import('./commands/WatchMachines'),
    FlushLogBuffers: () => import('./commands/FlushLogBuffers'),
    PruneLogs: () => import('./commands/PruneLogs'),
    RollUpLogCounts: () => import('./commands/RollUpLogCounts'),
    RelevelLogs: () => import('./commands/RelevelLogs'),
    BackfillLogCounts: () => import('./commands/BackfillLogCounts'),
    RunMonitors: () => import('./commands/RunMonitors'),
    RunDueBackups: () => import('./commands/RunDueBackups'),
    SendWeeklySummaries: () => import('./commands/SendWeeklySummaries'),
    PruneDeploySources: () => import('./commands/PruneDeploySources'),
    RunAppSchedules: () => import('./commands/RunAppSchedules'),
    AutoscaleApps: () => import('./commands/AutoscaleApps'),
    CleanUpAppCloud: () => import('./commands/CleanUpAppCloud'),
    ReleaseWaitingDeploys: () => import('./commands/ReleaseWaitingDeploys'),
    BackfillAppInstalls: () => import('./commands/BackfillAppInstalls'),
    WatchVulnerabilities: () => import('./commands/WatchVulnerabilities'),
    ProjectsTick: () => import('./commands/ProjectsTick'),
    MovesTick: () => import('./commands/MovesTick'),
    TidyImports: () => import('./commands/TidyImports'),
    CheckSecrets: () => import('./commands/CheckSecrets'),
    CheckImages: () => import('./commands/CheckImages'),
    CheckPanelHealth: () => import('./commands/CheckPanelHealth'),
    CheckPanelUpdates: () => import('./commands/CheckPanelUpdates'),
    FinishPanelUpdate: () => import('./commands/FinishPanelUpdate'),
    ClaimPanelUpdate: () => import('./commands/ClaimPanelUpdate'),
    PanelBackupDecrypt: () => import('./commands/PanelBackupDecrypt'),
    PanelBackupSchedule: () => import('./commands/PanelBackupSchedule'),
    SendInstallPing: () => import('./commands/SendInstallPing'),
    ShowInstallCode: () => import('./commands/ShowInstallCode'),
    InstallOwner: () => import('./commands/InstallOwner'),
    SetUserPassword: () => import('./commands/SetUserPassword'),
    PushIntegrationMetrics: () => import('./commands/PushIntegrationMetrics'),
    SyncRailwayIntegrations: () => import('./commands/SyncRailwayIntegrations'),
};

export class CommandNotFoundException extends Error {
    constructor(name: string) {
        super(`Command "${name}" is not defined.`);
        this.name = 'CommandNotFoundException';
    }
}

export class CommandNotPortedException extends Error {
    constructor(readonly command: string) {
        super(`Command "${command}" is not ported yet.`);
        this.name = 'CommandNotPortedException';
    }
}

export interface RegisteredCommand {
    name: string;
    /** PHP class, 'closure (routes/console.php)', 'framework' or 'package'. */
    class: string;
    description: string;
    synopsis: string | null;
    kind: 'app' | 'closure' | 'framework' | 'package';
    devOnly: boolean;
    load: (() => Promise<Partial<CommandModule>>) | null;
}

export function classBasename(phpClass: string): string {
    return phpClass.slice(phpClass.lastIndexOf('\\') + 1);
}

/** Every command: the app's (manifest), routes/console.php closures, framework ones, then the packages'. */
export function allCommands(): RegisteredCommand[] {
    const app = commandManifest.map((c: CommandManifestEntry) => ({
        name: c.name,
        class: c.class,
        description: c.description,
        synopsis: c.synopsis,
        kind: 'app' as const,
        devOnly: c.devOnly ?? false,
        load: commandModules[classBasename(c.class)] ?? null,
    }));
    const closures = Object.entries(closureCommands).map(([name, mod]) => ({
        name,
        class: 'closure (routes/console.php)',
        description: mod.description ?? '',
        synopsis: null,
        kind: 'closure' as const,
        devOnly: false,
        load: async () => mod,
    }));
    const framework = Object.entries(frameworkCommands).map(([name, mod]) => ({
        name,
        class: 'framework',
        description: mod.description ?? '',
        synopsis: null,
        kind: 'framework' as const,
        devOnly: false,
        load: async () => mod,
    }));
    // A package's commands (Extensions::addCommands), after the panel's, so a panel command of the same name wins.
    const packaged = (currentExtensions()?.commands() ?? []).map((mod) => ({
        name: parseSignature(mod.signature).name,
        class: 'package',
        description: mod.description ?? '',
        synopsis: null,
        kind: 'package' as const,
        devOnly: false,
        load: async () => mod,
    }));
    return [...app, ...closures, ...framework, ...packaged];
}

export function findCommand(name: string): RegisteredCommand | null {
    return allCommands().find((c) => c.name === name) ?? null;
}

/** The module for a command, or null when not ported. */
export async function loadCommand(name: string): Promise<CommandModule | null> {
    const entry = findCommand(name);
    if (!entry) throw new CommandNotFoundException(name);
    if (!entry.load) return null;
    const mod = await entry.load();
    if (typeof mod.handle !== 'function' || isNotPorted(mod.handle) || typeof mod.signature !== 'string') return null;
    return mod as CommandModule;
}

export async function isCommandPorted(name: string): Promise<boolean> {
    try {
        return (await loadCommand(name)) !== null;
    } catch {
        return false;
    }
}

export interface RunOptions {
    /** Where output also goes as it's written (the CLI passes process.stdout). */
    stream?: ((text: string) => void) | null;
    /** Write into this buffer (Command::call shares the caller's output). */
    output?: BufferedOutput | null;
    interaction?: Interaction | null;
}

export interface CommandResult {
    exitCode: number;
    output: string;
}

/** Split 'name --opt arg' into the name and the rest. */
function splitName(command: string, input: CommandInput): { name: string; input: CommandInput } {
    const trimmed = command.trim();
    const space = trimmed.search(/\s/);
    if (space === -1) return { name: trimmed, input };
    const rest = trimmed.slice(space + 1);
    if (typeof input === 'string') return { name: trimmed.slice(0, space), input: `${rest} ${input}`.trim() };
    if (Array.isArray(input) && input.length === 0) return { name: trimmed.slice(0, space), input: rest };
    throw new Error('Pass the arguments either in the command string or as input, not both.');
}

/**
 * Run a command and collect its output. Exceptions bubble (as from Artisan::call);
 * `cmd.fail()` returns exit code 1 with the message, like Laravel.
 */
export async function runCommand(command: string, input: CommandInput = [], options: RunOptions = {}): Promise<CommandResult> {
    const { name, input: rest } = splitName(command, input);
    const mod = await loadCommand(name);
    if (!mod) throw new CommandNotPortedException(name);
    const definition = parseSignature(mod.signature);
    const parsed = parseInput(definition, rest);
    const output = options.output ?? new BufferedOutput(options.stream ?? null, parsed.options.quiet === true);
    const start = output.contents().length;
    const ctx = new CommandContext({
        name,
        input: parsed,
        output,
        interaction: parsed.options['no-interaction'] === true ? null : (options.interaction ?? null),
        call: async (other, otherInput, into) => {
            const result = await runCommand(other, otherInput, { output: into ?? new BufferedOutput(null, true), interaction: options.interaction });
            return result.exitCode;
        },
    });
    let exitCode: number;
    try {
        exitCode = await runScoped(async () => Number((await mod.handle(ctx)) ?? 0));
    } catch (e) {
        if (!(e instanceof CommandFailedException)) throw e;
        ctx.components.error(e.message);
        exitCode = 1;
    }
    return { exitCode, output: output.contents().slice(start) };
}

let lastOutput = '';
/** routes/console.php's closure commands, kept by Artisan.reset(). */
const BUILT_IN_CLOSURES = new Set(Object.keys(closureCommands));

/** The Artisan facade for app code. */
export const Artisan = {
    /** Artisan::call(): run a command, return its exit code (output via Artisan.output()). */
    async call(command: string, input: CommandInput = []): Promise<number> {
        const result = await runCommand(command, input);
        lastOutput = result.output;
        return result.exitCode;
    },
    /** Artisan::output(): what the last call() wrote. */
    output(): string {
        return lastOutput;
    },
    /** Artisan::all(): every registered command name. */
    all(): string[] {
        return allCommands().map((c) => c.name);
    },
    has(name: string): boolean {
        return findCommand(name) !== null;
    },
    /** Artisan::command($signature, $closure)->purpose($description): a closure command. */
    command(signature: string, handle: CommandModule['handle'], description = ''): void {
        closureCommands[parseSignature(signature).name] = { signature, description, handle };
    },
    /** Remove a closure command registered with command() (tests). */
    forget(name: string): void {
        delete closureCommands[name];
    },
    /** Drop every closure command added with command() and the last output (tests: resetBackgroundFakes). */
    reset(): void {
        for (const name of Object.keys(closureCommands)) if (!BUILT_IN_CLOSURES.has(name)) delete closureCommands[name];
        lastOutput = '';
    },
};

// ------------------------------------------------------------------ $this->artisan() in tests

type Expectation =
    | { kind: 'output'; text: string }
    | { kind: 'outputContains'; text: string }
    | { kind: 'noOutput'; text: string | null }
    | { kind: 'noOutputContains'; text: string }
    | { kind: 'table'; text: string };

/**
 * Illuminate\Testing\PendingCommand: chain expectations, then `await` runs the command
 * and checks them. Resolves to { exitCode, output }.
 */
export class PendingCommand implements PromiseLike<CommandResult> {
    private expectations: Expectation[] = [];
    private questions: { question: string; answer: string | boolean; kind: 'ask' | 'confirm' | 'choice'; asked: boolean }[] = [];
    private expectedExitCode: number | null = null;
    private unexpectedExitCode: number | null = null;
    private promise: Promise<CommandResult> | null = null;

    constructor(
        private readonly command: string,
        private readonly input: CommandInput = [],
    ) {}

    expectsOutput(text: string): this {
        this.expectations.push({ kind: 'output', text });
        return this;
    }
    expectsOutputToContain(text: string): this {
        this.expectations.push({ kind: 'outputContains', text });
        return this;
    }
    doesntExpectOutput(text: string | null = null): this {
        this.expectations.push({ kind: 'noOutput', text });
        return this;
    }
    doesntExpectOutputToContain(text: string): this {
        this.expectations.push({ kind: 'noOutputContains', text });
        return this;
    }
    expectsTable(headers: string[], rows: unknown[][]): this {
        this.expectations.push({ kind: 'table', text: renderTable(headers, rows) });
        return this;
    }
    expectsQuestion(question: string, answer: string | boolean): this {
        this.questions.push({ question, answer, kind: 'ask', asked: false });
        return this;
    }
    expectsConfirmation(question: string, answer: 'yes' | 'no' = 'no'): this {
        this.questions.push({ question, answer: answer === 'yes', kind: 'confirm', asked: false });
        return this;
    }
    expectsChoice(question: string, answer: string): this {
        this.questions.push({ question, answer, kind: 'choice', asked: false });
        return this;
    }
    assertExitCode(code: number): this {
        this.expectedExitCode = code;
        return this;
    }
    assertNotExitCode(code: number): this {
        this.unexpectedExitCode = code;
        return this;
    }
    assertSuccessful(): this {
        return this.assertExitCode(0);
    }
    assertOk(): this {
        return this.assertExitCode(0);
    }
    assertFailed(): this {
        return this.assertNotExitCode(0);
    }

    private answer(kind: 'ask' | 'confirm' | 'choice', question: string): string | boolean {
        const q = this.questions.find((x) => !x.asked && x.question === question);
        if (!q) throw new AssertionError({ message: `Question "${question}" was not expected.` });
        q.asked = true;
        return q.answer;
    }

    /** Run now (PendingCommand::run()). */
    run(): Promise<CommandResult> {
        this.promise ??= this.execute();
        return this.promise;
    }

    private async execute(): Promise<CommandResult> {
        const output = new BufferedOutput();
        const interaction: Interaction = {
            ask: (q) => String(this.answer('ask', q)),
            confirm: (q) => this.answer('confirm', q) === true,
            choice: (q) => String(this.answer('choice', q)),
        };
        const result = await runCommand(this.command, this.input, { output, interaction });
        lastOutput = result.output;
        const fail = (message: string): never => {
            throw new AssertionError({ message: `${message}\n\nOutput:\n${result.output}` });
        };
        const lines = output.writes.map((w) => w.replace(/\n$/, ''));
        for (const e of this.expectations) {
            switch (e.kind) {
                case 'output':
                    if (!lines.includes(e.text)) fail(`Output "${e.text}" was not printed.`);
                    break;
                case 'outputContains':
                    if (!result.output.includes(e.text)) fail(`Output does not contain "${e.text}".`);
                    break;
                case 'noOutput':
                    if (e.text === null ? result.output.trim() !== '' : lines.includes(e.text)) {
                        fail(e.text === null ? 'The command was not expected to print anything.' : `Output "${e.text}" was printed.`);
                    }
                    break;
                case 'noOutputContains':
                    if (result.output.includes(e.text)) fail(`Output "${e.text}" was printed.`);
                    break;
                case 'table':
                    if (!result.output.includes(e.text)) fail(`Output does not contain the expected table:\n${e.text}`);
                    break;
            }
        }
        const unasked = this.questions.filter((q) => !q.asked);
        if (unasked.length) fail(`Question "${unasked[0].question}" was not asked.`);
        if (this.expectedExitCode !== null && result.exitCode !== this.expectedExitCode) {
            fail(`Expected status code ${this.expectedExitCode} but received ${result.exitCode}.`);
        }
        if (this.unexpectedExitCode !== null && result.exitCode === this.unexpectedExitCode) {
            fail(`Unexpected status code ${this.unexpectedExitCode} was received.`);
        }
        return result;
    }

    then<R1 = CommandResult, R2 = never>(onFulfilled?: ((value: CommandResult) => R1 | PromiseLike<R1>) | null, onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null): Promise<R1 | R2> {
        return this.run().then(onFulfilled, onRejected);
    }
}

/**
 * Run a command: `await artisan('x --y')` -> { exitCode, output }; in tests chain
 * Laravel's PendingCommand expectations before awaiting.
 */
export function artisan(command: string, input: CommandInput = []): PendingCommand {
    return new PendingCommand(command, input);
}
