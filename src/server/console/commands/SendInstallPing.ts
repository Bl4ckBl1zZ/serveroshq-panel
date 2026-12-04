/** app/Console/Commands/SendInstallPing.php: `install:ping`, the daily anonymous count, or `--show` to print it. */
import { Command, type CommandContext } from '@/server/console/Command';
import { Edition } from '@/server/support/Edition';
import { InstallPing } from '@/server/support/InstallPing';

export const signature = 'install:ping {--show : Print exactly what would be sent, without sending it}';

export const description = 'Send the anonymous install ping now, or show what it sends';

export async function handle(cmd: CommandContext): Promise<number> {
    if (cmd.option('show')) {
        cmd.line('Sent to ' + InstallPing.url() + ', as JSON:');
        cmd.line(// JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES: a flat object of plain values, four spaces.
            JSON.stringify(await InstallPing.payload(), null, 4));
        cmd.line(
            !Edition.selfHosted()
                ? 'Only self-hosted installs send it, so this one never does.'
                : !InstallPing.enabled()
                  ? "It's off (SERVEROS_TELEMETRY=false), so this install never sends it."
                  : 'Sent once a day at ' + (await InstallPing.dailyAt()) + '. Turn it off with SERVEROS_TELEMETRY=false.',
        );

        return Command.SUCCESS;
    }

    if (!InstallPing.enabled()) {
        cmd.info(
            Edition.selfHosted()
                ? 'The install ping is off (SERVEROS_TELEMETRY=false), so nothing was sent.'
                : 'Only self-hosted installs send the install ping, so nothing was sent.',
        );

        return Command.SUCCESS;
    }

    const error = await InstallPing.send();
    if (error !== null) {
        cmd.warn(error);
    } else {
        cmd.info('Sent.');
    }

    return Command.SUCCESS;
}
