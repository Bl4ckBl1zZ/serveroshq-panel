/**
 * app/Console/Commands/RegisterDaemonRelease.php: `daemon:release`, register signed daemon
 * releases from their manifest-<arch>.json files so machines update to them.
 */
import fs from 'node:fs';
import { Command, type CommandContext } from '@/server/console/Command';
import { DaemonRelease } from '@/server/models/DaemonRelease';

export const signature = "daemon:release {manifests* : manifest-<arch>.json files} {--channel= : stable or canary (defaults to the manifest's)}";

export const description = 'Register a signed daemon release so machines update to it';

function readable(file: string): boolean {
    try {
        fs.accessSync(file, fs.constants.R_OK);
        return true;
    } catch {
        return false;
    }
}

export async function handle(cmd: CommandContext): Promise<number> {
    const given = cmd.argument('manifests');
    const files = Array.isArray(given) ? given.map(String) : given === null || given === undefined ? [] : [String(given)];
    for (const file of files) {
        let manifest: unknown = null;
        if (readable(file)) {
            try {
                manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
            } catch {
                manifest = null;
            }
        }
        const m = manifest !== null && typeof manifest === 'object' ? (manifest as Record<string, unknown>) : null;
        const isset = (key: string) => m !== null && m[key] !== undefined && m[key] !== null;
        if (m === null || Array.isArray(m) || !isset('version') || !isset('sha256') || !isset('signature')) {
            cmd.error(`${file} isn't a release manifest.`);
            return Command.FAILURE;
        }

        const arch = m.arch ?? /-(amd64|arm64)\.json\n?$/.exec(file)?.[1] ?? null;
        const option = cmd.option('channel');
        const channel = (typeof option === 'string' && option !== '' && option !== '0' ? option : null) ?? m.channel ?? 'stable';
        if (!(DaemonRelease.ARCHES as readonly unknown[]).includes(arch) || !(DaemonRelease.CHANNELS as readonly unknown[]).includes(channel)) {
            cmd.error(`${file}: couldn't tell the architecture (amd64 or arm64) or channel (stable or canary).`);
            return Command.FAILURE;
        }

        const release = await DaemonRelease.query().updateOrCreate(
            { version: m.version, arch },
            {
                channel,
                sha256: m.sha256,
                signature: m.signature,
                min_from: m.min_from ?? null,
                notes_url: m.notes_url ?? null,
            },
        );

        cmd.components.info(`${release.version} (${String(arch)}) is on the ${String(channel)} channel, served from ${release.toCandidate().url}`);
        if (!release.binaryIsServed()) {
            cmd.components.warn(`Its binary isn’t in ${DaemonRelease.path(release.version)} yet, so machines will fail to download it until it is.`);
        }
    }

    const stable = await DaemonRelease.publishStableVersion();
    if (stable !== null) {
        cmd.components.info(`New machines install ${stable}.`);
    }

    return Command.SUCCESS;
}
