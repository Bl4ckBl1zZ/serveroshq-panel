/**
 * App\Support\Backups\ReceiverKey (app/Support/Backups/ReceiverKey.php): a new ed25519 key
 * pair for a machine that takes other machines' backups, made with ssh-keygen in a private
 * temporary folder that's removed again.
 *
 *   const { private: key, public: pub } = await ReceiverKey.make().generate();
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { app } from '@/server/laravel/container';
import { storagePath } from '@/server/laravel/paths';
import { Str } from '@/server/laravel/str';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

const run = promisify(execFile);

export class ReceiverKey {
    static readonly phpClass = 'App\\Support\\Backups\\ReceiverKey';

    /** app(ReceiverKey::class): a test can bind another under the PHP class name. */
    static make(): ReceiverKey {
        return app.make<ReceiverKey>(ReceiverKey.phpClass, () => new ReceiverKey());
    }

    async generate(): Promise<{ private: string; public: string }> {
        const dir = storagePath('app/private/tmp-keys/' + Str.random(16));
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

        try {
            try {
                await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'serveros-backups', '-f', `${dir}/key`]);
            } catch {
                throw new RuntimeException('Could not make a key for the receiving machine.');
            }

            return {
                private: fs.readFileSync(`${dir}/key`, 'utf8'),
                public: fs.readFileSync(`${dir}/key.pub`, 'utf8').trim(),
            };
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
}
