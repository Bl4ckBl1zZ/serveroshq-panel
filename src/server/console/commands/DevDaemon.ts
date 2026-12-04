/**
 * app/Console/Dev/DevDaemon.php: `dev:daemon` (dev only). Builds the local daemon release,
 * configures the panel and starts the gateway in Docker (docker/daemon-local/*.sh).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { Command, type CommandContext } from '@/server/console/Command';
import { basePath, publicPath, storagePath } from '@/server/laravel/paths';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export const signature = 'dev:daemon {--rebuild : Rebuild the daemon even when a local release exists}';

export const description = 'Build the local daemon release, configure the panel and start the gateway in Docker';

const sha1File = (file: string) => createHash('sha1').update(fs.readFileSync(file)).digest('hex');

/** DevDaemon::copyHerdCa(): the gateway and test nodes trust Herd's local CA. */
export function copyHerdCa(): void {
    const source = `${process.env.HOME ?? ''}/Library/Application Support/Herd/config/valet/CA/LaravelValetCASelfSigned.pem`;
    try {
        fs.accessSync(source, fs.constants.R_OK);
    } catch {
        throw new RuntimeException(`Herd's CA was not found at ${source}. Is Herd installed and serving serveros.test over HTTPS?`);
    }

    const target = basePath('docker/test-node/herd-ca.pem');
    if (!fs.existsSync(target) || sha1File(target) !== sha1File(source)) {
        fs.copyFileSync(source, target);
    }
}

function executable(file: string): boolean {
    try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

function script(cmd: CommandContext, name: string, title: string): boolean {
    cmd.components.info(`${title}.`);
    const result = spawnSync(basePath(`docker/daemon-local/${name}`), [], { cwd: basePath(), encoding: 'utf8', maxBuffer: 1 << 30 });
    cmd.output.write(`${result.stdout ?? ''}${result.stderr ?? ''}`);
    if (result.status !== 0) {
        cmd.error(`docker/daemon-local/${name} failed.`);
    }

    return result.status === 0;
}

export async function handle(cmd: CommandContext): Promise<number> {
    if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
        cmd.error('Docker is not running. Start Docker Desktop and try again.');
        return Command.FAILURE;
    }

    try {
        copyHerdCa();
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        cmd.error(e.message);
        return Command.FAILURE;
    }

    const built = fs.existsSync(publicPath('releases/daemon/stable/VERSION')) && executable(storagePath('app/private/gateway/serveros-gateway'));

    if (built && !cmd.option('rebuild')) {
        cmd.components.info('Using the existing local daemon release. Pass --rebuild to build it again.');
    } else if (!script(cmd, 'build.sh', 'Building the daemon (the first build takes several minutes)')) {
        return Command.FAILURE;
    }

    if (!script(cmd, 'setup.sh', 'Configuring the panel') || !script(cmd, 'start-gateway.sh', 'Starting the gateway')) {
        return Command.FAILURE;
    }

    cmd.components.info('Ready. Run `npm run artisan -- dev:node` to start a test node.');

    return Command.SUCCESS;
}
