import { once } from 'node:events';
import { Command } from '@/server/console/Command';
import { PanelBackupCipher } from '@/server/support/Updates/PanelBackupCipher';

export const signature = 'panel:backup-decrypt';
export const description = 'Decrypt a backup of the install with the recovery key on the first line of stdin';

export async function* openBackup(input: AsyncIterable<Buffer>) {
    const source = input[Symbol.asyncIterator]();
    let line = '';
    for (;;) {
        const { value, done } = await source.next();
        if (done) throw new Error('Missing recovery key.');
        const end = value.indexOf(10);
        if (line.length + (end < 0 ? value.length : end) > 512) throw new Error('Invalid recovery key.');
        if (end < 0) {
            line += value.toString('latin1');
            continue;
        }
        line += value.toString('latin1', 0, end);
        async function* body(first: Buffer) {
            yield first;
            yield* { [Symbol.asyncIterator]: () => source };
        }
        yield* PanelBackupCipher.decrypt(body(value.subarray(end + 1)), line);
        return;
    }
}

export async function handle(): Promise<number> {
    try {
        for await (const bytes of openBackup(process.stdin)) {
            if (!process.stdout.write(bytes)) await once(process.stdout, 'drain');
        }
        await new Promise<void>((resolve) => process.stdout.write('', () => resolve()));
        return Command.SUCCESS;
    } catch (error) {
        process.stderr.write((error instanceof Error ? error.message : 'Couldn’t open the backup.') + '\n');
        return Command.FAILURE;
    }
}
