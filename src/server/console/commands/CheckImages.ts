/**
 * app/Console/Commands/CheckImages.php: `images:check`, every 15 minutes. Checks containers
 * against their registries for newer images (each machine about once an hour), then looks up
 * the packages of images machines have read since the last run, and asks for the next ones.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { Machine } from '@/server/models/Machine';
import { ImageScanner } from '@/server/support/Images/ImageScanner';
import { ImageUpdates } from '@/server/support/Images/ImageUpdates';

export const signature = `images:check
        {--machine= : Check this machine (its id) now, whether it’s due or not}`;

export const description = 'Check containers for newer images and known vulnerabilities in their images';

export async function handle(cmd: CommandContext): Promise<number> {
    const updates = ImageUpdates.make();
    const scanner = ImageScanner.make();
    const option = cmd.option('machine');

    let machines: Machine[];
    // PHP truthiness: '0' and '' mean no machine.
    if (option !== null && option !== undefined && option !== false && option !== '' && option !== '0') {
        machines = await Machine.query()
            .whereKey(Number.parseInt(String(option), 10) || 0)
            .get();
    } else {
        machines = [];
        for (const machine of await ImageUpdates.due()) {
            const oldest = await machine.containerImages().min('checked_at');
            if (
                oldest === null ||
                oldest === undefined ||
                Carbon.parse(oldest as string).lt(now().subMinutes(55)) ||
                (await machine.containerImages().count()) < ImageUpdates.containers(machine).length
            ) {
                machines.push(machine);
            }
        }
    }

    let newer = 0;
    for (const machine of machines) {
        try {
            newer += await updates.check(machine);
        } catch (e) {
            report(e);
            cmd.warn(`${machine.name}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    cmd.line(`checked ${machines.length} machines, ${newer} containers with a newer image`);

    try {
        cmd.line('findings: ' + (await scanner.process()));
        cmd.line('asked for packages: ' + (await scanner.queue()));
    } catch (e) {
        report(e);
        cmd.warn('scan failed: ' + (e instanceof Error ? e.message : String(e)));
    }

    return Command.SUCCESS;
}
