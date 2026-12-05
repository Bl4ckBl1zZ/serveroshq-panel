/**
 * App\Support\DeploySources\DeploySourcePacker (app/Support/DeploySources/DeploySourcePacker.php):
 * turns an uploaded zip into a one-commit bare Git repository the machine clones like any
 * other, leaving out dependencies, build folders and .env files, and detects what it is.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation';
import { report } from '@/server/log';
import type { DeploySource } from '@/server/models/DeploySource';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';

const SKIP_DIRECTORIES = ['node_modules', '.git', '.next', '.nuxt', '.svelte-kit', '.turbo', '.vercel', '.cache', '__MACOSX', 'vendor'];
const SKIP_FILES = ['.DS_Store', 'Thumbs.db'];

export class DeploySourcePacker {
    static readonly KEY = 'App\\Support\\DeploySources\\DeploySourcePacker';
    static readonly MAX_FILES = 50_000;
    static readonly MAX_UNPACKED_BYTES = 4 * 1024 * 1024 * 1024;

    constructor(
        private readonly detector: RepositoryDetector,
        private readonly maxUnpackedBytes: number = DeploySourcePacker.MAX_UNPACKED_BYTES,
    ) {}

    static make(): DeploySourcePacker {
        return app.make<DeploySourcePacker>(DeploySourcePacker.KEY, () => new DeploySourcePacker(RepositoryDetector.make()));
    }

    async pack(source: DeploySource): Promise<void> {
        const work = source.directory() + '/work';
        fs.rmSync(work, { recursive: true, force: true });
        fs.mkdirSync(work, { recursive: true });

        try {
            const count = await this.extract(source.zipPath(), work);
            const root = this.unwrap(work);

            await this.git(root, ['init', '-q', '-b', 'main']);
            await this.git(root, ['add', '-A']);
            await this.git(root, ['-c', 'user.name=ServerOS', '-c', 'user.email=deploys@serveros.com', 'commit', '-q', '-m', 'Uploaded ' + source.filename]);
            const commit = (await this.git(root, ['rev-parse', 'HEAD'])).trim();

            fs.rmSync(source.repoPath(), { recursive: true, force: true });
            await this.git(source.directory(), ['clone', '-q', '--bare', root, source.repoPath()]);

            await source.forceFill({ status: 'ready', commit, files: count, detection: this.detect(root) }).save();
        } finally {
            fs.rmSync(work, { recursive: true, force: true });
            fs.rmSync(source.zipPath(), { force: true });
        }
    }

    async recommit(source: DeploySource, message: string): Promise<string> {
        const repo = source.repoPath();
        const commit = (await this.git(repo, ['-c', 'user.name=ServerOS', '-c', 'user.email=deploys@serveros.com', 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', message])).trim();
        await this.git(repo, ['update-ref', 'HEAD', commit]);
        await source.forceFill({ commit }).save();

        return commit;
    }

    private async extract(zipPath: string, into: string): Promise<number> {
        let zip: ZipFile;
        try {
            zip = await new Promise<ZipFile>((resolve, reject) =>
                yauzl.open(zipPath, { lazyEntries: true, autoClose: false, decodeStrings: false, validateEntrySizes: false }, (err, file) => (err ? reject(err) : resolve(file))),
            );
        } catch {
            throw this.fail('That file isn’t a zip we can open.');
        }

        try {
            if (zip.entryCount > DeploySourcePacker.MAX_FILES) {
                throw this.fail(`That zip has more than ${DeploySourcePacker.MAX_FILES.toLocaleString('en-US')} files. Leave out node_modules and build folders.`);
            }

            let total = 0;
            let kept = 0;

            for (;;) {
                const entry = await nextEntry(zip).catch(() => {
                    throw this.fail('Couldn’t read every file in that zip.');
                });
                if (entry === null) break;
                const name = decodeName(entry).replace(/\\/g, '/');

                if (this.skipped(name)) continue;
                if (name.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(name) || name.includes('\0')) {
                    throw this.fail('That zip has a file path that points outside the project.');
                }

                // ZipArchive::OPSYS_UNIX is 3; S_IFLNK in the high word.
                if (entry.versionMadeBy >> 8 === 3 && ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) continue;

                const target = into + '/' + name;
                if (name.endsWith('/')) {
                    try {
                        fs.mkdirSync(target, { recursive: true });
                    } catch {
                        throw this.fail('Couldn’t read every file in that zip.');
                    }
                    continue;
                }

                // The size in the zip's header is whatever the uploader wrote there, so it only
                // turns away honest big zips early. The real limit is the bytes we write: copy at
                // most one byte past what's left, then check.
                const remaining = this.maxUnpackedBytes - total;
                if (entry.uncompressedSize > remaining) throw this.tooBig();

                let written: number;
                try {
                    fs.mkdirSync(path.dirname(target), { recursive: true });
                    written = await copyAtMost(zip, entry, target, remaining + 1);
                } catch {
                    throw this.fail('Couldn’t read every file in that zip.');
                }

                total += written;
                if (total > this.maxUnpackedBytes) throw this.tooBig();
                kept++;
            }

            if (kept === 0) throw this.fail('That zip is empty once dependencies and build folders are left out.');

            return kept;
        } finally {
            zip.close();
        }
    }

    private skipped(name: string): boolean {
        const segments = name.split('/').filter((segment) => segment !== '');
        const file = segments[segments.length - 1] ?? '';

        if (segments.some((segment) => SKIP_DIRECTORIES.includes(segment))) return true;
        if (!name.endsWith('/') && /^\.env(\..+)?$/.test(file) && !/\.(example|sample|dist)$/.test(file)) return true;

        return SKIP_FILES.includes(file);
    }

    private unwrap(work: string): string {
        const entries = fs.readdirSync(work);

        return entries.length === 1 && fs.statSync(work + '/' + entries[0]).isDirectory() ? work + '/' + entries[0] : work;
    }

    private detect(root: string): Record<string, unknown> {
        const files = fs
            .readdirSync(root)
            .filter((name) => name !== '.git')
            .sort();
        const contents: Record<string, string> = {};
        for (const manifest of [...RepositoryDetector.MANIFESTS, ...RepositoryDetector.HINTS, ...RepositoryDetector.ENV_EXAMPLES]) {
            const file = root + '/' + manifest;
            if (fs.existsSync(file) && fs.statSync(file).isFile()) {
                const fd = fs.openSync(file, 'r');
                try {
                    const buffer = Buffer.alloc(512 * 1024);
                    const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
                    contents[manifest] = buffer.subarray(0, read).toString('utf8');
                } finally {
                    fs.closeSync(fd);
                }
            }
        }

        // The same as a repository: its port, example settings, and Railpack for code no
        // template knows.
        return this.detector.describe(files, contents) as unknown as Record<string, unknown>;
    }

    private git(cwd: string, args: string[]): Promise<string> {
        return new Promise((resolve, reject) => {
            execFile('git', args, { cwd, timeout: 300_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
                if (error) {
                    report(new Error(`git ${args.join(' ')} failed: ${stderr}`));
                    reject(this.fail('Couldn’t prepare that upload. Try again, or contact support.'));
                    return;
                }
                resolve(stdout);
            });
        });
    }

    private tooBig(): ValidationException {
        return this.fail('That zip unpacks to more than 4 GB. Leave out node_modules and build folders.');
    }

    private fail(message: string): ValidationException {
        return ValidationException.withMessages({ file: [message] });
    }
}

function decodeName(entry: Entry): string {
    const raw = entry.fileName as unknown;

    return Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
}

function nextEntry(zip: ZipFile): Promise<Entry | null> {
    return new Promise((resolve, reject) => {
        const onEntry = (entry: Entry): void => {
            cleanup();
            resolve(entry);
        };
        const onEnd = (): void => {
            cleanup();
            resolve(null);
        };
        const onError = (error: Error): void => {
            cleanup();
            reject(error);
        };
        const cleanup = (): void => {
            zip.off('entry', onEntry);
            zip.off('end', onEnd);
            zip.off('error', onError);
        };
        zip.on('entry', onEntry);
        zip.on('end', onEnd);
        zip.on('error', onError);
        zip.readEntry();
    });
}

/** stream_copy_to_stream($in, $out, $limit): the bytes written, never more than the limit. */
async function copyAtMost(zip: ZipFile, entry: Entry, target: string, limit: number): Promise<number> {
    const stream = await new Promise<Readable>((resolve, reject) => zip.openReadStream(entry, (err, s) => (err ? reject(err) : resolve(s))));
    const out = fs.openSync(target, 'w');
    let written = 0;
    try {
        for await (const chunk of stream as AsyncIterable<Buffer>) {
            const piece = chunk.length > limit - written ? chunk.subarray(0, limit - written) : chunk;
            fs.writeSync(out, piece);
            written += piece.length;
            if (written >= limit) {
                stream.destroy();
                break;
            }
        }
    } finally {
        fs.closeSync(out);
    }

    return written;
}
