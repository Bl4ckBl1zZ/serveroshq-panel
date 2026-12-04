/**
 * app/Console/Commands/SyncDaemonReleases.php: `daemon:sync-releases` (self-hosted, hourly
 * at :29). Copies the daemon releases serveros.com offers, so a self-hosted panel's
 * machines update too; a new stable release is offered to its machines at once.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { ConnectionException, Http } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { Validator } from '@/server/laravel/validation';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import { validUrl } from '@/server/actions/Machines/CreateJoinCommand';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';

export const signature = 'daemon:sync-releases';

export const description = "Copy the daemon releases serveros.com offers, so a self-hosted panel's machines update too";

export async function handle(cmd: CommandContext): Promise<number> {
    const updates = DaemonUpdates.make();
    const feed = String(config('daemon.release_feed_url') ?? '');
    if (!validUrl(feed)) {
        cmd.error('Set DAEMON_RELEASE_FEED_URL to the feed to copy releases from.');
        return Command.FAILURE;
    }

    const fresh = new Set<string>();
    for (const channel of DaemonRelease.CHANNELS) {
        for (const arch of DaemonRelease.ARCHES) {
            let response;
            try {
                response = await Http.timeout(15).acceptJson().get(feed, { channel, arch });
            } catch (e) {
                if (!(e instanceof ConnectionException)) throw e;
                cmd.warn(`Couldn't reach ${feed}: ${e.message}`);
                return Command.FAILURE;
            }
            if (response.status() === 404) continue;
            const data = response.successful() ? response.json() : null;
            const validator = Validator.make(data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}, {
                version: ['required', 'string', 'max:40', 'regex:/^v?\\d+\\.\\d+\\.\\d+([-+][0-9A-Za-z.\\-+]+)?$/'],
                channel: ['required', `in:${DaemonRelease.CHANNELS.join(',')}`],
                sha256: ['required', 'string', 'regex:/^[0-9a-f]{64}$/i'],
                signature: ['required', 'string', 'max:200'],
                min_from: ['nullable', 'string', 'max:40'],
                notes_url: ['nullable', 'url', 'max:255'],
            });
            if (await validator.fails()) {
                cmd.warn(`${feed} answered ${response.status()} for ${channel} ${arch}, not a release.`);
                continue;
            }

            const validated = await validator.validated();
            const release = await DaemonRelease.query().updateOrCreate({ version: validated.version, arch }, { ...validated, arch });
            if (release.wasRecentlyCreated) {
                cmd.info(`${release.version} (${release.channel}, ${arch}) is new.`);
                if (release.channel === 'stable') fresh.add(arch);
            }
        }
    }

    for (const arch of fresh) {
        await updates.push(arch);
    }

    return Command.SUCCESS;
}
