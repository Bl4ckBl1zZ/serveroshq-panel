/** app/Console/Commands/ShowInstallCode.php: `install:code`, the setup code that opens a self-hosted install's web installer. */
import { Command, type CommandContext } from '@/server/console/Command';
import { config } from '@/server/laravel/config';
import { Edition } from '@/server/support/Edition';
import { Installer } from '@/server/support/Install/Installer';
import { SetupCode } from '@/server/support/Install/SetupCode';

export const signature = `install:code
        {--new : Make a new code (anyone who entered the old one has to enter this one)}
        {--plain : Only the code, or nothing once the install is set up (for scripts)}
        {--banner : As the web container prints it as it starts, with where to open the installer}`;

export const description = 'Show the setup code that opens a self-hosted install’s web installer';

export async function handle(cmd: CommandContext): Promise<number> {
    if (!Edition.selfHosted()) {
        cmd.error('Only a self-hosted install has a setup code.');

        return Command.FAILURE;
    }

    const installer = Installer.make();
    const code = new SetupCode();

    if (await installer.isSetUp()) {
        if (!cmd.option('plain') && !cmd.option('banner')) cmd.info('This install is set up already, so there’s no setup code.');

        return Command.SUCCESS;
    }

    let value: string;
    try {
        installer.ensureAppKey();
        value = cmd.option('new') ? await code.regenerate() : await code.current();
    } catch (e) {
        cmd.error(e instanceof Error ? e.message : String(e));

        return Command.FAILURE;
    }

    if (cmd.option('plain')) {
        cmd.line(value);

        return Command.SUCCESS;
    }

    const url = String(config('app.url') ?? '').replace(/\/+$/, '') + '/install';
    if (cmd.option('banner')) {
        cmd.line('');
        cmd.line('  ServerOS isn’t set up yet. Open ' + url);
        cmd.line('  and enter this setup code: ' + value);
        cmd.line('  (see it again with: ' + (Installer.docker() ? 'serveros-panel setup-code' : 'npm run artisan -- install:code') + ')');
        cmd.line('');

        return Command.SUCCESS;
    }

    cmd.line('Setup code: <options=bold>' + value + '</>');
    cmd.line('Enter it at ' + url + ' to set up this install.');

    return Command.SUCCESS;
}
