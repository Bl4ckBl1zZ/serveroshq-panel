/**
 * The console: signature and input parsing, the registry, the artisan runner and
 * PendingCommand expectations ($this->artisan(...)->expectsOutput(...)).
 */
import { AssertionError } from 'node:assert';
import { afterEach, describe, expect, it } from 'vitest';
import { InvalidInputException, parseInput, parseSignature, renderTable, tokenize } from '@/server/console/Command';
import { commandManifest } from '@/server/console/commandManifest';
import { inspiringQuote, INSPIRING_QUOTES } from '@/server/console/closures';
import { allCommands, Artisan, artisan, CommandNotPortedException, commandModules, isCommandPorted, loadCommand } from '@/server/console/kernel';

afterEach(() => {
    Artisan.forget('test:greet');
    Artisan.forget('test:ask');
});

describe('signatures', () => {
    it('parses arguments and options the way Illuminate\\Console\\Parser does', () => {
        const def = parseSignature(`security:cves
            {--machine= : Only this machine}
            {--no-send : Find, but don't email}`);
        expect(def.name).toBe('security:cves');
        expect(def.options).toEqual([
            { name: 'machine', shortcut: null, acceptsValue: true, array: false, default: null, description: 'Only this machine' },
            { name: 'no-send', shortcut: null, acceptsValue: false, array: false, default: false, description: "Find, but don't email" },
        ]);

        const d2 = parseSignature('daemon:release {manifests* : manifest-<arch>.json files} {--channel= : stable or canary} {name?} {--limit=200} {--model=*} {--Q|queue}');
        expect(d2.arguments.map((a) => [a.name, a.required, a.array])).toEqual([
            ['manifests', true, true],
            ['name', false, false],
        ]);
        expect(d2.options.find((o) => o.name === 'limit')?.default).toBe('200');
        expect(d2.options.find((o) => o.name === 'model')).toMatchObject({ acceptsValue: true, array: true, default: [] });
        expect(d2.options.find((o) => o.name === 'queue')).toMatchObject({ shortcut: 'Q', acceptsValue: false });
    });

    it('binds argv, strings and Artisan::call arrays', () => {
        const def = parseSignature('admin:grant {email : The account} {--revoke} {--model=*} {--limit=200}');
        expect(parseInput(def, ['--revoke', 'ada@example.com'])).toMatchObject({ arguments: { email: 'ada@example.com' }, options: { revoke: true, model: [], limit: '200' } });
        expect(parseInput(def, "admin:grant 'ada lovelace@example.com' --model=A --model B --limit=5")).toMatchObject({
            arguments: { email: 'ada lovelace@example.com' },
            options: { revoke: false, model: ['A', 'B'], limit: '5' },
        });
        expect(parseInput(def, { email: 'x@y.z', '--revoke': true, '--model': ['App\\Models\\ChatPost'] })).toMatchObject({
            arguments: { email: 'x@y.z' },
            options: { revoke: true, model: ['App\\Models\\ChatPost'] },
        });
        expect(parseInput(def, ['-n', 'a@b.c']).options['no-interaction']).toBe(true);
    });

    it('refuses what Symfony refuses', () => {
        const def = parseSignature('admin:grant {email} {--revoke}');
        expect(() => parseInput(def, [])).toThrow(new InvalidInputException('Not enough arguments (missing: "email").'));
        expect(() => parseInput(def, ['a', 'b'])).toThrow('Too many arguments to "admin:grant" command, expected arguments "email".');
        expect(() => parseInput(def, ['a', '--nope'])).toThrow('The "--nope" option does not exist.');
        expect(() => parseInput(def, ['a', '--revoke=yes'])).toThrow('The "--revoke" option does not accept a value.');
        expect(() => parseInput(parseSignature('apps:autoscale'), ['x'])).toThrow('No arguments expected for "apps:autoscale" command, got "x".');
    });

    it('splits command lines like a shell', () => {
        expect(tokenize(`model:prune --model='App\\Models\\ChatPost' "two words" a\\ b`)).toEqual(['model:prune', '--model=App\\Models\\ChatPost', 'two words', 'a b']);
    });

    it('renders tables like Symfony', () => {
        expect(renderTable(['Name', 'Value'], [['a', 'long value'], ['bb', null]])).toBe(
            ['+------+------------+', '| Name | Value      |', '+------+------------+', '| a    | long value |', '| bb   |            |', '+------+------------+'].join('\n'),
        );
    });
});

describe('registry', () => {
    it('lists the 48 app commands from the manifest, plus framework ones', () => {
        expect(commandManifest).toHaveLength(47);
        const names = allCommands().map((c) => c.name);
        expect(names).toContain('inspire');
        expect(names.filter((n) => commandManifest.some((c) => c.name === n)).length + 1).toBe(48);
        for (const name of ['queue:work', 'queue:retry', 'schedule:run', 'schedule:list', 'model:prune']) expect(names).toContain(name);
    });

    it('treats a command without a module as not ported', async () => {
        // Every app command is ported now, so one is taken out for this check.
        expect(await isCommandPorted('backups:run-due')).toBe(true);
        const saved = commandModules.RunDueBackups;
        delete commandModules.RunDueBackups;
        try {
            expect(await isCommandPorted('backups:run-due')).toBe(false);
            expect(await loadCommand('backups:run-due')).toBeNull();
            await expect(artisan('backups:run-due')).rejects.toThrow(new CommandNotPortedException('backups:run-due'));
        } finally {
            commandModules.RunDueBackups = saved;
        }
        await expect(artisan('nope:nope')).rejects.toThrow('Command "nope:nope" is not defined.');
    });

    it('finds the daemon:ca port', async () => {
        expect(await isCommandPorted('daemon:ca')).toBe(true);
    });
});

describe('running commands', () => {
    it('collects output and the exit code', async () => {
        Artisan.command('test:greet {name} {--shout} {--times=1}', (cmd) => {
            for (let i = 0; i < Number(cmd.option('times')); i++) {
                const text = `Hello ${String(cmd.argument('name'))}`;
                cmd.info(cmd.option('shout') ? text.toUpperCase() : text);
            }
            cmd.table(['a'], [['b']]);
            return cmd.option('shout') ? 1 : 0;
        });
        const result = await artisan('test:greet Ada --times=2');
        expect(result.exitCode).toBe(0);
        expect(result.output).toBe('Hello Ada\nHello Ada\n+---+\n| a |\n+---+\n| b |\n+---+\n');

        expect(await Artisan.call('test:greet', { name: 'Bo', '--shout': true })).toBe(1);
        expect(Artisan.output()).toContain('HELLO BO');
    });

    it('turns cmd.fail() into exit code 1 with the message', async () => {
        Artisan.command('test:greet', (cmd) => cmd.fail('Nope.'));
        const result = await artisan('test:greet');
        expect(result.exitCode).toBe(1);
        expect(result.output).toContain('ERROR  Nope.');
    });

    it('lets exceptions bubble, as Artisan::call does', async () => {
        Artisan.command('test:greet', () => {
            throw new Error('broken');
        });
        await expect(artisan('test:greet')).rejects.toThrow('broken');
    });

    it('answers questions with the default when not interactive', async () => {
        Artisan.command('test:ask', async (cmd) => {
            cmd.line(String(await cmd.confirm('Sure?', true)));
        });
        expect((await Artisan.call('test:ask', ['--no-interaction'])) === 0).toBe(true);
        expect(Artisan.output()).toBe('true\n');
    });

    it('prints an inspiring quote', async () => {
        expect(inspiringQuote(() => 0)).toBe('\n  “ Act only according to that maxim whereby you can, at the same time, will that it should become a universal law. ”\n  — Immanuel Kant\n');
        const { output, exitCode } = await artisan('inspire');
        expect(exitCode).toBe(0);
        expect(INSPIRING_QUOTES.some((q) => output.includes(q.split(' - ')[0].trim()))).toBe(true);
    });
});

describe('PendingCommand expectations', () => {
    const greet = () =>
        Artisan.command('test:greet {name?}', (cmd) => {
            cmd.info('Hello there');
            cmd.line('Second line');
            return cmd.argument('name') === 'fail' ? 1 : 0;
        });

    it('pass when the command does what they say', async () => {
        greet();
        await artisan('test:greet')
            .expectsOutput('Hello there')
            .expectsOutputToContain('Second')
            .doesntExpectOutput('Nope')
            .doesntExpectOutputToContain('Nope')
            .assertSuccessful();
        await artisan('test:greet fail').assertFailed();
        await artisan('test:greet fail').assertExitCode(1);
    });

    it('fail with Laravel-like messages', async () => {
        greet();
        await expect(artisan('test:greet').expectsOutput('Hello')).rejects.toThrow(AssertionError);
        await expect(artisan('test:greet').expectsOutput('Hello')).rejects.toThrow('Output "Hello" was not printed.');
        await expect(artisan('test:greet').expectsOutputToContain('Bye')).rejects.toThrow('Output does not contain "Bye".');
        await expect(artisan('test:greet').doesntExpectOutput('Hello there')).rejects.toThrow('Output "Hello there" was printed.');
        await expect(artisan('test:greet').doesntExpectOutput()).rejects.toThrow('The command was not expected to print anything.');
        await expect(artisan('test:greet fail').assertSuccessful()).rejects.toThrow('Expected status code 0 but received 1.');
        await expect(artisan('test:greet').assertFailed()).rejects.toThrow('Unexpected status code 0 was received.');
    });

    it('answer questions the test expects, and fail on others', async () => {
        Artisan.command('test:ask', async (cmd) => {
            if (await cmd.confirm('Delete everything?')) cmd.info(`Deleted ${String(await cmd.ask('Which?'))}`);
        });
        await artisan('test:ask').expectsConfirmation('Delete everything?', 'yes').expectsQuestion('Which?', 'logs').expectsOutput('Deleted logs').assertSuccessful();
        await expect(artisan('test:ask')).rejects.toThrow('Question "Delete everything?" was not expected.');
        await expect(artisan('test:ask').expectsConfirmation('Delete everything?', 'no').expectsQuestion('Which?', 'x')).rejects.toThrow('Question "Which?" was not asked.');
    });
});
