/**
 * The console command contract (Illuminate\Console\Command, Symfony input/output).
 *
 * A command is a module `src/server/console/commands/<PhpClassBasename>.ts`:
 *
 *   // app/Console/Commands/GrantAdmin.php
 *   //   protected $signature = 'admin:grant {email : The account to make an admin} {--revoke : Take admin away instead}';
 *   export const signature = 'admin:grant {email : The account to make an admin} {--revoke : Take admin away instead}';
 *   export const description = 'Let someone open the ServerOS admin pages (or stop them)';
 *   export async function handle(cmd: CommandContext): Promise<number> {
 *       const email = cmd.argument('email') as string;
 *       if (cmd.option('revoke')) { ... }
 *       cmd.info(`${email} is an admin now.`);
 *       return Command.SUCCESS;
 *   }
 *
 * plus one line in `commandModules` (console/kernel.ts). `handle` may return void (= 0).
 * Wrap it in notPorted(...) to register a stub.
 *
 * Output is collected (cmd.output.fetch()) and, from the CLI, streamed to stdout.
 * Styles (<info>, <comment>...) are not rendered, as with Laravel's BufferedOutput.
 */

export const Command = {
    SUCCESS: 0,
    FAILURE: 1,
    INVALID: 2,
} as const;

// ------------------------------------------------------------------ signature

export interface ArgumentDefinition {
    name: string;
    required: boolean;
    array: boolean;
    default: string | string[] | null;
    description: string;
}

export interface OptionDefinition {
    name: string;
    shortcut: string | null;
    /** false: a flag (--force); true: takes a value (--host=). */
    acceptsValue: boolean;
    array: boolean;
    default: string | string[] | boolean | null;
    description: string;
    /** `{--no-send}` style negatable flags are just flags named no-send (as in Laravel). */
}

export interface CommandDefinition {
    name: string;
    arguments: ArgumentDefinition[];
    options: OptionDefinition[];
}

/** Illuminate\Console\Parser::parse(signature). */
export function parseSignature(signature: string): CommandDefinition {
    const name = /[^\s]+/.exec(signature.trim())?.[0];
    if (!name) throw new Error('Unable to determine command name from signature.');
    const args: ArgumentDefinition[] = [];
    const options: OptionDefinition[] = [];
    for (const m of signature.matchAll(/\{\s*(.*?)\s*\}/gs)) {
        let token = m[1];
        let description = '';
        const sep = token.indexOf(' : ');
        if (sep !== -1) {
            description = token.slice(sep + 3).trim();
            token = token.slice(0, sep).trim();
        } else if (/\s:\s*$/.test(token)) {
            token = token.replace(/\s:\s*$/, '');
        }
        if (token.startsWith('--')) options.push(parseOption(token.slice(2), description));
        else args.push(parseArgument(token, description));
    }
    return { name, arguments: args, options };
}

function parseArgument(token: string, description: string): ArgumentDefinition {
    if (token.endsWith('?*')) return { name: token.slice(0, -2), required: false, array: true, default: [], description };
    if (token.endsWith('*')) return { name: token.slice(0, -1), required: true, array: true, default: [], description };
    if (token.endsWith('?')) return { name: token.slice(0, -1), required: false, array: false, default: null, description };
    const eq = /(.+)=\*(.+)/.exec(token);
    if (eq) return { name: eq[1], required: false, array: true, default: eq[2].split(',').map((s) => s.trim()), description };
    const def = /(.+)=(.*)/.exec(token);
    if (def) return { name: def[1], required: false, array: false, default: def[2], description };
    return { name: token, required: true, array: false, default: null, description };
}

function parseOption(token: string, description: string): OptionDefinition {
    let shortcut: string | null = null;
    const parts = token.split('|');
    if (parts.length > 1) {
        shortcut = parts[0];
        token = parts[1];
    }
    if (token.endsWith('=*')) return { name: token.slice(0, -2), shortcut, acceptsValue: true, array: true, default: [], description };
    if (token.endsWith('=')) return { name: token.slice(0, -1), shortcut, acceptsValue: true, array: false, default: null, description };
    const arr = /(.+)=\*(.+)/.exec(token);
    if (arr) return { name: arr[1], shortcut, acceptsValue: true, array: true, default: arr[2].split(',').map((s) => s.trim()), description };
    const def = /(.+)=(.+)/.exec(token);
    if (def) return { name: def[1], shortcut, acceptsValue: true, array: false, default: def[2], description };
    return { name: token, shortcut, acceptsValue: false, array: false, default: false, description };
}

// ------------------------------------------------------------------ input

export type CommandValue = string | string[] | boolean | null;
/**
 * What `artisan(name, input)` accepts:
 *   - a string: 'monitors:run --prune' (the name may be included or not)
 *   - argv: ['--host=panel.example.com', 'init']
 *   - Artisan::call's array: { email: 'a@b.c', '--revoke': true, '--model': ['App\\Models\\ChatPost'] }
 */
export type CommandInput = string | string[] | Record<string, unknown>;

export class InvalidInputException extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'InvalidInputException';
    }
}

/** Split a command line like a shell (quotes, backslash escapes). */
export function tokenize(line: string): string[] {
    const out: string[] = [];
    let cur = '';
    let quote: '"' | "'" | null = null;
    let has = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
            if (c === quote) quote = null;
            else if (c === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
            else cur += c;
        } else if (c === '"' || c === "'") {
            quote = c;
            has = true;
        } else if (/\s/.test(c)) {
            if (has || cur) out.push(cur);
            cur = '';
            has = false;
        } else if (c === '\\' && i + 1 < line.length) {
            cur += line[++i];
            has = true;
        } else {
            cur += c;
            has = true;
        }
    }
    if (quote) throw new InvalidInputException(`Unterminated quote in: ${line}`);
    if (has || cur) out.push(cur);
    return out;
}

export interface ParsedInput {
    arguments: Record<string, CommandValue>;
    options: Record<string, CommandValue>;
}

/** Options every command accepts (Symfony's application definition). */
export const GLOBAL_OPTIONS: OptionDefinition[] = [
    { name: 'help', shortcut: 'h', acceptsValue: false, array: false, default: false, description: 'Display help for the given command.' },
    { name: 'quiet', shortcut: 'q', acceptsValue: false, array: false, default: false, description: 'Do not output any message' },
    { name: 'verbose', shortcut: 'v', acceptsValue: false, array: false, default: false, description: 'Increase the verbosity of messages' },
    { name: 'no-interaction', shortcut: 'n', acceptsValue: false, array: false, default: false, description: 'Do not ask any interactive question' },
    { name: 'ansi', shortcut: null, acceptsValue: false, array: false, default: false, description: 'Force ANSI output' },
    { name: 'no-ansi', shortcut: null, acceptsValue: false, array: false, default: false, description: 'Disable ANSI output' },
    { name: 'env', shortcut: null, acceptsValue: true, array: false, default: null, description: 'The environment the command should run under' },
];

/** Bind input to a definition (Symfony ArgvInput / ArrayInput + validate()). */
export function parseInput(definition: CommandDefinition, input: CommandInput = []): ParsedInput {
    const options: Record<string, CommandValue> = {};
    const args: Record<string, CommandValue> = {};
    const allOptions = [...definition.options, ...GLOBAL_OPTIONS];
    const findOption = (name: string) => allOptions.find((o) => o.name === name);
    const findShortcut = (s: string) => allOptions.find((o) => o.shortcut !== null && o.shortcut.split('|').includes(s));

    const setOption = (opt: OptionDefinition, value: unknown) => {
        if (!opt.acceptsValue) {
            if (value !== true && value !== null && value !== undefined && value !== false) {
                throw new InvalidInputException(`The "--${opt.name}" option does not accept a value.`);
            }
            options[opt.name] = value !== false;
            return;
        }
        if (opt.array) {
            const list = Array.isArray(options[opt.name]) ? (options[opt.name] as string[]) : [];
            // A bare `--name` (no value) adds nothing rather than the string 'null'.
            const values = (Array.isArray(value) ? value : [value]).filter((v) => v !== null && v !== undefined).map(String);
            options[opt.name] = [...list, ...values];
            return;
        }
        options[opt.name] = value === null || value === undefined ? null : String(value);
    };

    const positional: string[] = [];
    if (typeof input === 'string' || Array.isArray(input)) {
        const tokens = typeof input === 'string' ? tokenize(input) : [...input];
        if (tokens[0] === definition.name) tokens.shift();
        let onlyArgs = false;
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (onlyArgs) {
                positional.push(token);
            } else if (token === '--') {
                onlyArgs = true;
            } else if (token.startsWith('--')) {
                const eq = token.indexOf('=');
                const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
                const opt = findOption(name);
                if (!opt) throw new InvalidInputException(`The "--${name}" option does not exist.`);
                if (eq !== -1) {
                    setOption(opt, token.slice(eq + 1));
                } else if (opt.acceptsValue) {
                    const next = tokens[i + 1];
                    if (next !== undefined && !next.startsWith('-')) {
                        setOption(opt, next);
                        i++;
                    } else {
                        setOption(opt, null);
                    }
                } else {
                    setOption(opt, true);
                }
            } else if (token.startsWith('-') && token.length > 1) {
                const name = token.slice(1, 2);
                const opt = findShortcut(name);
                if (!opt) throw new InvalidInputException(`The "-${name}" option does not exist.`);
                if (opt.acceptsValue) {
                    const rest = token.slice(2).replace(/^=/, '');
                    if (rest) setOption(opt, rest);
                    else if (tokens[i + 1] !== undefined && !tokens[i + 1].startsWith('-')) setOption(opt, tokens[++i]);
                    else setOption(opt, null);
                } else {
                    setOption(opt, true);
                    // -vvv style repeats
                }
            } else {
                positional.push(token);
            }
        }
    } else {
        for (const [key, value] of Object.entries(input)) {
            if (key.startsWith('--')) {
                const opt = findOption(key.slice(2));
                if (!opt) throw new InvalidInputException(`The "${key}" option does not exist.`);
                setOption(opt, value);
            } else if (key.startsWith('-')) {
                const opt = findShortcut(key.slice(1));
                if (!opt) throw new InvalidInputException(`The "${key}" option does not exist.`);
                setOption(opt, value);
            } else if (key === 'command') {
                continue;
            } else {
                const def = definition.arguments.find((a) => a.name === key);
                if (!def) throw new InvalidInputException(`The "${key}" argument does not exist.`);
                args[key] = def.array ? (Array.isArray(value) ? value.map(String) : [String(value)]) : value === null || value === undefined ? null : String(value);
            }
        }
    }

    // positional -> arguments in order
    let p = 0;
    for (const def of definition.arguments) {
        if (def.array) {
            if (p < positional.length) {
                args[def.name] = positional.slice(p);
                p = positional.length;
            }
        } else if (p < positional.length) {
            args[def.name] = positional[p++];
        }
    }
    if (p < positional.length) {
        const extra = positional.slice(p);
        throw new InvalidInputException(
            definition.arguments.length === 0
                ? `No arguments expected for "${definition.name}" command, got "${extra[0]}".`
                : `Too many arguments to "${definition.name}" command, expected arguments "${definition.arguments.map((a) => a.name).join('" "')}".`,
        );
    }

    const missing = definition.arguments.filter((a) => a.required && (args[a.name] === undefined || (Array.isArray(args[a.name]) && (args[a.name] as string[]).length === 0)));
    if (missing.length) throw new InvalidInputException(`Not enough arguments (missing: "${missing.map((a) => a.name).join(', ')}").`);

    for (const def of definition.arguments) if (args[def.name] === undefined) args[def.name] = def.default;
    for (const opt of allOptions) if (options[opt.name] === undefined) options[opt.name] = opt.default;
    return { arguments: args, options };
}

// ------------------------------------------------------------------ output

export class BufferedOutput {
    /** Every write, in order (what expectsOutput matches against). */
    readonly writes: string[] = [];
    private buffer = '';

    constructor(
        private readonly stream: ((text: string) => void) | null = null,
        public quiet = false,
    ) {}

    write(text: string | string[], newline = false): void {
        for (const t of Array.isArray(text) ? text : [text]) {
            const plain = stripTags(t) + (newline ? '\n' : '');
            this.writes.push(stripTags(t));
            if (this.quiet) continue;
            this.buffer += plain;
            this.stream?.(plain);
        }
    }

    writeln(text: string | string[] = ''): void {
        this.write(text, true);
    }

    /** Everything written so far (and clears it, like BufferedOutput::fetch()). */
    fetch(): string {
        const out = this.buffer;
        this.buffer = '';
        return out;
    }

    /** Everything written so far, without clearing. */
    contents(): string {
        return this.buffer;
    }

    createProgressBar(max = 0): ProgressBar {
        return new ProgressBar(this, max);
    }
}

/** Strip Symfony console style tags (<info>, <fg=gray>, </>...). */
export function stripTags(text: string): string {
    return text.replace(/<\/?(?:info|comment|question|error|warning|options=[^>]*|fg=[^>]*|bg=[^>]*|href=[^>]*)?>/g, '');
}

export class ProgressBar {
    private current = 0;
    constructor(
        private readonly output: BufferedOutput,
        private max: number,
    ) {}
    start(max?: number): void {
        if (max !== undefined) this.max = max;
        this.current = 0;
    }
    advance(step = 1): void {
        this.current += step;
    }
    setProgress(step: number): void {
        this.current = step;
    }
    setMessage(_message: string): void {}
    finish(): void {
        this.current = this.max || this.current;
        this.output.writeln(` ${this.current}/${this.max || this.current} [============================] 100%`);
    }
    getProgress(): number {
        return this.current;
    }
}

/** Symfony's default Table style. */
export function renderTable(headers: string[], rows: unknown[][]): string {
    const cells = rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c))));
    const widths = headers.map((h, i) => Math.max([...h].length, ...cells.map((r) => [...(r[i] ?? '')].length)));
    const cols = Math.max(headers.length, ...cells.map((r) => r.length));
    for (let i = widths.length; i < cols; i++) widths[i] = Math.max(...cells.map((r) => [...(r[i] ?? '')].length));
    const border = '+' + widths.map((w) => '-'.repeat(w + 2)).join('+') + '+';
    const line = (r: string[]) => '|' + widths.map((w, i) => ` ${(r[i] ?? '').padEnd(w + (r[i] ?? '').length - [...(r[i] ?? '')].length)} `).join('|') + '|';
    const out = [border];
    if (headers.length) out.push(line(headers), border);
    for (const r of cells) out.push(line(r));
    out.push(border);
    return out.join('\n');
}

// ------------------------------------------------------------------ the command's view

export class CommandFailedException extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CommandFailedException';
    }
}

export interface Interaction {
    /** Answer to a question, or undefined to fall back to the default. */
    ask?(question: string, fallback: string | null): Promise<string | null | undefined> | string | null | undefined;
    /** Like ask, without echoing what is typed. Falls back to ask when missing. */
    secret?(question: string, fallback: string | null): Promise<string | null | undefined> | string | null | undefined;
    confirm?(question: string, fallback: boolean): Promise<boolean | undefined> | boolean | undefined;
    choice?(question: string, choices: string[], fallback: string | null): Promise<string | undefined> | string | undefined;
}

export interface CommandContextOptions {
    name: string;
    input: ParsedInput;
    output: BufferedOutput;
    interaction?: Interaction | null;
    /** Runs another command (Command::call). */
    call?: (name: string, input: CommandInput, output: BufferedOutput | null) => Promise<number>;
}

export class CommandContext {
    readonly name: string;
    readonly output: BufferedOutput;
    private readonly input: ParsedInput;
    private readonly interaction: Interaction | null;
    private readonly caller: CommandContextOptions['call'];

    /** $this->components: Laravel's styled one-liners (rendered plain). */
    readonly components: {
        info: (message: string) => void;
        warn: (message: string) => void;
        error: (message: string) => void;
        alert: (message: string) => void;
        line: (style: string, message: string) => void;
        bulletList: (items: string[]) => void;
        twoColumnDetail: (first: string, second?: string | null) => void;
        task: (description: string, task?: () => unknown) => Promise<void>;
    };

    constructor(opts: CommandContextOptions) {
        this.name = opts.name;
        this.input = opts.input;
        this.output = opts.output;
        this.interaction = opts.interaction ?? null;
        this.caller = opts.call;
        const block = (label: string, message: string) => {
            this.output.writeln('');
            this.output.writeln(`  ${label}  ${message}`);
            this.output.writeln('');
        };
        this.components = {
            info: (m) => block('INFO', m),
            warn: (m) => block('WARN', m),
            error: (m) => block('ERROR', m),
            alert: (m) => block('ALERT', m),
            line: (style, m) => block(style.toUpperCase(), m),
            bulletList: (items) => {
                for (const item of items) this.output.writeln(`  ⇂ ${item}`);
                this.output.writeln('');
            },
            twoColumnDetail: (first, second = null) => {
                const dots = '.'.repeat(Math.max(1, 80 - first.length - (second?.length ?? 0) - 6));
                this.output.writeln(`  ${first} ${second === null ? '' : `${dots} ${second}`}`.trimEnd());
            },
            task: async (description, task) => {
                let ok = true;
                try {
                    ok = task ? (await task()) !== false : true;
                } catch (e) {
                    ok = false;
                    this.output.writeln(`  ${description} FAIL`);
                    throw e;
                }
                this.output.writeln(`  ${description} ${ok ? 'DONE' : 'FAIL'}`);
            },
        };
    }

    // ---- input

    argument(name: string): CommandValue {
        if (!(name in this.input.arguments)) throw new InvalidInputException(`The "${name}" argument does not exist.`);
        return this.input.arguments[name];
    }

    arguments(): Record<string, CommandValue> {
        return { command: this.name, ...this.input.arguments };
    }

    hasArgument(name: string): boolean {
        return name in this.input.arguments;
    }

    option(name: string): CommandValue {
        if (!(name in this.input.options)) throw new InvalidInputException(`The "${name}" option does not exist.`);
        return this.input.options[name];
    }

    options(): Record<string, CommandValue> {
        return { ...this.input.options };
    }

    hasOption(name: string): boolean {
        return name in this.input.options;
    }

    // ---- output

    line(text = '', _style?: string | null): void {
        this.output.writeln(text);
    }
    info(text: string): void {
        this.output.writeln(text);
    }
    comment(text: string): void {
        this.output.writeln(text);
    }
    question(text: string): void {
        this.output.writeln(text);
    }
    warn(text: string): void {
        this.output.writeln(text);
    }
    error(text: string): void {
        this.output.writeln(text);
    }
    alert(text: string): void {
        const stars = '*'.repeat(text.length + 12);
        this.output.writeln(stars);
        this.output.writeln(`*     ${text}     *`);
        this.output.writeln(stars);
        this.output.writeln('');
    }
    newLine(count = 1): void {
        for (let i = 0; i < count; i++) this.output.writeln('');
    }
    table(headers: string[], rows: unknown[][]): void {
        this.output.writeln(renderTable(headers, rows));
    }
    /** $this->fail($message): stop with exit code 1. */
    fail(message = 'Command failed manually.'): never {
        throw new CommandFailedException(message);
    }

    withProgressBar<T>(items: Iterable<T> | number, fn: (item: T | number) => unknown): Promise<void> {
        return (async () => {
            const list = typeof items === 'number' ? Array.from({ length: items }, (_, i) => i) : [...items];
            const bar = this.output.createProgressBar(list.length);
            bar.start();
            for (const item of list) {
                await fn(item as T);
                bar.advance();
            }
            bar.finish();
        })();
    }

    // ---- interaction (non-interactive: the default, as with --no-interaction)

    async ask(question: string, fallback: string | null = null): Promise<string | null> {
        const answer = await this.interaction?.ask?.(question, fallback);
        return answer === undefined ? fallback : answer;
    }

    async secret(question: string, fallback: string | null = null): Promise<string | null> {
        if (!this.interaction?.secret) return this.ask(question, fallback);
        const answer = await this.interaction.secret(question, fallback);
        return answer === undefined ? fallback : answer;
    }

    async confirm(question: string, fallback = false): Promise<boolean> {
        const answer = await this.interaction?.confirm?.(question, fallback);
        return answer === undefined ? fallback : answer;
    }

    async choice(question: string, choices: string[], fallback: string | null = null): Promise<string | null> {
        const answer = await this.interaction?.choice?.(question, choices, fallback);
        return answer === undefined ? fallback : answer;
    }

    // ---- other commands

    /** $this->call(): run another command, writing to this command's output. */
    async call(name: string, input: CommandInput = {}): Promise<number> {
        if (!this.caller) throw new Error('This command context cannot call other commands.');
        return this.caller(name, input, this.output);
    }

    /** $this->callSilently(). */
    async callSilently(name: string, input: CommandInput = {}): Promise<number> {
        if (!this.caller) throw new Error('This command context cannot call other commands.');
        return this.caller(name, input, null);
    }
}

/** What a command module exports. */
export interface CommandModule {
    signature: string;
    description?: string;
    /** Hidden from `list` ($hidden). */
    hidden?: boolean;
    handle: (cmd: CommandContext) => Promise<number | void> | number | void;
}
