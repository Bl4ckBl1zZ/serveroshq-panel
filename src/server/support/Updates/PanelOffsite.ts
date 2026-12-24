import { Sleep } from '@/server/laravel/sleep';
import type { S3Bucket } from '@/server/support/Backups/S3Bucket';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { PanelBackupCipher } from './PanelBackupCipher';
import { wholeTar } from './WholeTar';

async function retry<T>(request: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await request();
        } catch (error) {
            if (!(error instanceof RuntimeException) || attempt >= 3) throw error;
            await Sleep.for(500 * attempt).milliseconds();
        }
    }
}

export class PanelOffsite {
    private readonly prefix: string;

    constructor(private readonly bucket: S3Bucket, installId: string, private readonly partBytes = 16 * 1024 * 1024) {
        if (!/^[a-zA-Z0-9_-]+$/.test(installId) || !Number.isSafeInteger(partBytes) || partBytes < 1) throw new Error('Invalid backup settings.');
        this.prefix = bucket.key(`serveros-panel/${installId}`) + '/';
    }

    private key(stamp: string) {
        if (!/^\d{8}-\d{6}$/.test(stamp)) throw new RuntimeException(`${stamp} isn’t a backup’s name.`);
        return this.prefix + stamp + '.tar.enc';
    }

    async send(input: AsyncIterable<Uint8Array>, publicKey: string, stamp: string) {
        const key = this.key(stamp);
        const part = Buffer.allocUnsafe(this.partBytes);
        let used = 0;
        let bytes = 0;
        let upload: string | undefined;
        const tags = new Map<number, string>();
        const sendPart = async (id: string) => {
            const number = tags.size + 1;
            tags.set(number, await retry(() => this.bucket.uploadPart(key, id, number, part.subarray(0, used))));
            used = 0;
        };
        try {
            for await (const piece of PanelBackupCipher.encrypt(wholeTar(input), publicKey)) {
                bytes += piece.length;
                for (let at = 0; at < piece.length;) {
                    if (used === part.length) {
                        upload ??= await retry(() => this.bucket.startUpload(key));
                        await sendPart(upload);
                    }
                    const n = Math.min(part.length - used, piece.length - at);
                    part.set(piece.subarray(at, at + n), used);
                    used += n;
                    at += n;
                }
            }
            if (upload === undefined) {
                await retry(() => this.bucket.put(key, part.subarray(0, used)));
            } else {
                const id = upload;
                await sendPart(id);
                try {
                    await retry(() => this.bucket.finishUpload(key, id, tags));
                } catch (error) {
                    // The answer to one that finished can get lost, and trying again then
                    // gets NoSuchUpload: the backup is there, at its size, so it was sent.
                    if (!(error instanceof RuntimeException) || !(await this.arrived(key, bytes))) throw error;
                }
            }
        } catch (error) {
            if (upload !== undefined) await this.bucket.abortUpload(key, upload);
            throw error;
        }
        return { key, bytes };
    }

    async finish(stamp: string, keep: number) {
        if (!Number.isSafeInteger(keep) || keep < 1) throw new Error('Invalid retention count.');
        const sent = this.key(stamp);
        const ours = (await this.bucket.keys(this.prefix)).filter((key) => key.startsWith(this.prefix) && /^\d{8}-\d{6}\.tar\.enc$/.test(key.slice(this.prefix.length)));
        if (!ours.includes(sent)) throw new Error('The backup is missing at the destination, so no older backups were removed.');
        let removed = 0;
        for (const old of ours.sort().reverse().slice(keep)) {
            if (old === sent) continue;
            await this.bucket.delete(old);
            removed++;
        }
        return removed;
    }

    /** Removes a backup that was sent while the server failed to read it whole, so it can't be mistaken for a good one. */
    async discard(stamp: string): Promise<void> {
        const key = this.key(stamp);
        await retry(() => this.bucket.delete(key));
    }

    private async arrived(key: string, bytes: number): Promise<boolean> {
        try {
            return (await this.bucket.size(key)) === bytes;
        } catch (error) {
            if (error instanceof RuntimeException) return false;
            throw error;
        }
    }
}
