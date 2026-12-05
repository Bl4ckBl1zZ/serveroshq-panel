/**
 * App\Support\Imports\Dokploy\DokployBundle (app/Support/Imports/Dokploy/DokployBundle.php): a
 * project Dokploy exported (Project, Export): a JSON envelope around the project's rows,
 * gzipped and sealed with AES-256-GCM under a key scrypt derives from the passphrase.
 */
import { createGunzip } from 'node:zlib';
import { createDecipheriv as decipher, scrypt } from 'node:crypto';
import { __ } from '@/server/laravel/translator';
import { asList, isArray, isInt } from '@/server/support/Integrations/php';
import { ImportFailed } from '../ImportFailed';

export interface DokployTree {
    project: Record<string, unknown>;
    tags: Record<string, unknown>[];
    environments: Record<string, unknown>[];
    services: Record<string, unknown>[];
    warnings: string[];
    exportedAt: string | null;
}

const t = (text: string): string => __(text);

const isMap = (value: unknown): value is Record<string, unknown> => isArray(value);

function decode(contents: string): unknown {
    try {
        return JSON.parse(contents);
    } catch {
        return null;
    }
}

/** base64_decode($value, true): strict, null when it isn't base64. */
function base64(value: unknown): Buffer | null {
    if (typeof value !== 'string' || value === '') return null;
    const stripped = value.replace(/[\t\n\r ]/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(stripped) || stripped.replace(/=+$/, '').length % 4 === 1) return null;

    return Buffer.from(stripped, 'base64');
}

export const DokployBundle = {
    FORMAT: 'dokploy-project-export',

    /** The most its JSON may open up to: an export holds settings, so this is already a very large one. */
    MAX_BYTES: 8 * 1024 * 1024,

    /** The biggest file ServerOS takes. Exports are a few kilobytes: they hold settings, not data. */
    MAX_UPLOAD_KB: 5 * 1024,

    /** Whether a file looks like an export at all, before anyone types its passphrase. */
    looksLikeOne(contents: string): boolean {
        const envelope = decode(contents);

        return isMap(envelope) && (envelope as Record<string, unknown>).format === DokployBundle.FORMAT;
    },

    /** The export's project, opened with its passphrase. */
    async open(contents: string, passphrase: string): Promise<DokployTree> {
        const envelope = decode(contents);
        if (!isMap(envelope) || envelope.format !== DokployBundle.FORMAT) {
            throw new ImportFailed(t('That isn’t a Dokploy export. In Dokploy, open the project and choose Export to get a .dokploy file.'));
        }
        const version = envelope.formatVersion ?? null;
        if (!isInt(version) || version < 1) {
            throw new ImportFailed(t('That Dokploy export is damaged. Export the project again.'));
        }
        if (version > 1) {
            throw new ImportFailed(t('That export comes from a newer Dokploy than ServerOS can read yet.'));
        }
        const kdf = isMap(envelope.kdf) ? envelope.kdf : {};
        const salt = base64(kdf.salt);
        const iv = base64(envelope.iv);
        const tag = base64(envelope.tag);
        const data = base64(envelope.data);
        if (salt === null || iv === null || tag === null || data === null || tag.length !== 16) {
            throw new ImportFailed(t('That Dokploy export is damaged. Export the project again.'));
        }

        const key = await derive(passphrase, salt);
        let compressed: Buffer;
        try {
            const cipher = decipher('aes-256-gcm', key, iv);
            cipher.setAAD(Buffer.from(`${DokployBundle.FORMAT}:1`));
            cipher.setAuthTag(tag);
            compressed = Buffer.concat([cipher.update(data), cipher.final()]);
        } catch {
            throw new ImportFailed(t('The passphrase is wrong, or the file was changed after it was exported.'), 'passphrase');
        }
        const json = await inflate(compressed);
        const payload = json === null ? null : decode(json);
        if (!isMap(payload) || Array.isArray(payload) || !isMap(payload.project) || !isMap(payload.environments) || !isMap(payload.services)) {
            throw new ImportFailed(t('That Dokploy export is damaged. Export the project again.'));
        }

        return {
            project: payload.project,
            tags: asList(payload.tags ?? []).filter(isMap),
            environments: asList(payload.environments).filter(isMap),
            services: asList(payload.services).filter(isMap),
            warnings: asList(payload.warnings ?? []).filter((w): w is string => typeof w === 'string'),
            exportedAt: typeof envelope.exportedAt === 'string' ? envelope.exportedAt : null,
        };
    },
};

/** Scrypt.derive(passphrase, salt, 32768, 8, 1, 32), off the event loop: it takes 32 MB and a noticeable moment of CPU. */
function derive(passphrase: string, salt: Buffer): Promise<Buffer> {
    const [n, r, p] = [32768, 8, 1];

    return new Promise((resolve, reject) => {
        scrypt(passphrase, salt, 32, { N: n, r, p, maxmem: 128 * n * r * (p + 2) + 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key)));
    });
}

/**
 * The export's JSON, opened a piece at a time so one that opens up to more than ServerOS reads
 * is turned down before it's all in memory. Null when it isn't gzip.
 */
function inflate(compressed: Buffer): Promise<string | null> {
    return new Promise((resolve, reject) => {
        const gunzip = createGunzip();
        const pieces: Buffer[] = [];
        let size = 0;
        let done = false;
        gunzip.on('data', (piece: Buffer) => {
            if (done) return;
            size += piece.length;
            if (size > DokployBundle.MAX_BYTES) {
                done = true;
                gunzip.destroy();
                reject(new ImportFailed(t('That export opens up to more than ServerOS reads. Export one project at a time.')));
                return;
            }
            pieces.push(piece);
        });
        gunzip.on('error', () => {
            if (done) return;
            done = true;
            resolve(null);
        });
        gunzip.on('end', () => {
            if (done) return;
            done = true;
            resolve(Buffer.concat(pieces).toString('utf8'));
        });
        gunzip.end(compressed);
    });
}

