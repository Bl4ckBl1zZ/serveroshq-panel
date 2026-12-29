/**
 * `php artisan`, for the port:
 *
 *   tsx src/server/console/cli.ts <command> [arguments] [--options]
 *   tsx src/server/console/cli.ts admin:grant --revoke ada@example.com
 *   tsx src/server/console/cli.ts list
 *
 * Loads .env, connects to the database, runs the command with output streamed to stdout,
 * and exits with its code. Exceptions are printed (like Laravel's console handler) with
 * exit code 1. Questions are asked on the terminal unless --no-interaction or no TTY.
 */
import readline from 'node:readline/promises';
import { loadEnvFiles } from '@/server/laravel/env';
import type { Interaction } from './Command';

function terminalInteraction(): Interaction | null {
    if (!process.stdin.isTTY) return null;
    const prompt = async (text: string) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        try {
            return await rl.question(text);
        } finally {
            rl.close();
        }
    };
    return {
        async ask(question, fallback) {
            const answer = await prompt(` ${question}${fallback ? ` [${fallback}]` : ''}\n > `);
            return answer === '' ? fallback : answer;
        },
        async secret(question, fallback) {
            // Symfony's hidden question: what is typed isn't echoed.
            process.stdout.write(` ${question}\n > `);
            const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
            (rl as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = () => {};
            try {
                const answer = await rl.question('');
                return answer === '' ? fallback : answer;
            } finally {
                rl.close();
                process.stdout.write('\n');
            }
        },
        async confirm(question, fallback) {
            const answer = (await prompt(` ${question} (yes/no) [${fallback ? 'yes' : 'no'}]\n > `)).trim().toLowerCase();
            return answer === '' ? fallback : ['y', 'yes'].includes(answer);
        },
        async choice(question, choices, fallback) {
            const list = choices.map((c, i) => `  [${i}] ${c}`).join('\n');
            const answer = (await prompt(` ${question}${fallback ? ` [${fallback}]` : ''}\n${list}\n > `)).trim();
            if (answer === '') return fallback ?? undefined;
            return choices[Number(answer)] ?? answer;
        },
    };
}

export async function main(argv: string[]): Promise<number> {
    loadEnvFiles();
    const [name = 'list', ...rest] = argv;
    const { connect } = await import('@/server/db');
    await connect();
    await import('@/server/models');
    await import('@/server/events');
    // The panel's own providers that register into the Extensions (src/server/providers).
    await import('@/server/providers');
    await import('@/server/packages');
    // Make the Extensions now, so the packages' boot callbacks run before config, commands or the schedule are read.
    (await import('@/server/support/Extensions/Extensions')).extensions();
    const { runCommand } = await import('./kernel');
    const { workerSignals } = await import('./framework');
    const stop = () => {
        if (workerSignals.stopping) process.exit(130);
        workerSignals.stopping = true;
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    try {
        const result = await runCommand(name, rest, { stream: (t) => process.stdout.write(t), interaction: terminalInteraction() });
        return result.exitCode;
    } catch (e) {
        const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        process.stderr.write(`\n   ${message}\n\n`);
        if (e instanceof Error && e.stack && process.env.APP_DEBUG === 'true') process.stderr.write(`${e.stack}\n`);
        return 1;
    }
}

const isEntry = process.argv[1] !== undefined && /(?:console[\\/]cli\.ts|[\\/]artisan\.mjs)$/.test(process.argv[1]);
if (isEntry) {
    main(process.argv.slice(2)).then(
        (code) => process.exit(code),
        (e) => {
            process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
            process.exit(1);
        },
    );
}
