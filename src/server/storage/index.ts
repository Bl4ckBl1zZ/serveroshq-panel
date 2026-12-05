/**
 * Storage facade (Illuminate\Filesystem, local driver only): disks from
 * config('filesystems.disks') — `local` = storage/app/private, `public` =
 * storage/app/public served at APP_URL/storage.
 *
 *   await Storage.disk('public').put(`avatars/${name}`, bytes);
 *   Storage.disk('public').url(path);
 *   Storage.fake('public');   // tests: a temp dir, plus assertExists/assertMissing
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { expect } from './expect';
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { storagePath } from '@/server/laravel/paths';

interface DiskConfig {
    driver: string;
    root?: string;
    url?: string;
}

function storageRoot(): string {
    return process.env.APP_STORAGE_PATH ?? storagePath();
}

function defaultDisks(): Record<string, DiskConfig> {
    const url = String(config('app.url', 'http://localhost')).replace(/\/+$/, '');
    return {
        local: { driver: 'local', root: path.join(storageRoot(), 'app/private') },
        public: { driver: 'local', root: path.join(storageRoot(), 'app/public'), url: `${url}/storage` },
    };
}

export interface PutOptions {
    visibility?: 'public' | 'private';
}

export class LocalDisk {
    constructor(
        readonly name: string,
        readonly root: string,
        readonly baseUrl: string | null = null,
    ) {}

    path(p = ''): string {
        const root = path.resolve(this.root);
        const full = path.resolve(root, p.replace(/^\/+/, ''));
        const rel = path.relative(root, full);
        if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error(`Path is outside of the disk root: ${p}`);
        return full;
    }

    async put(p: string, contents: string | Uint8Array | ArrayBuffer, _options: PutOptions | string = {}): Promise<boolean> {
        const full = this.path(p);
        await fs.promises.mkdir(path.dirname(full), { recursive: true });
        await fs.promises.writeFile(full, contents instanceof ArrayBuffer ? new Uint8Array(contents) : contents);
        return true;
    }

    /** putFile(dir, file): stores under a random 40-char name with the file's extension; returns the path. */
    async putFile(dir: string, file: { arrayBuffer(): Promise<ArrayBuffer>; extension?: () => string; name?: string }): Promise<string> {
        const ext = file.extension?.() ?? (file.name?.includes('.') ? file.name.split('.').pop() : '');
        const name = crypto.randomBytes(30).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 40) + (ext ? `.${ext}` : '');
        return this.putFileAs(dir, file, name);
    }

    async putFileAs(dir: string, file: { arrayBuffer(): Promise<ArrayBuffer> }, name: string): Promise<string> {
        const p = [dir.replace(/\/+$/, ''), name].filter(Boolean).join('/');
        await this.put(p, new Uint8Array(await file.arrayBuffer()));
        return p;
    }

    async get(p: string): Promise<string | null> {
        try {
            return await fs.promises.readFile(this.path(p), 'utf8');
        } catch {
            return null;
        }
    }

    async getBytes(p: string): Promise<Buffer | null> {
        try {
            return await fs.promises.readFile(this.path(p));
        } catch {
            return null;
        }
    }

    exists(p: string): boolean {
        return fs.existsSync(this.path(p));
    }

    missing(p: string): boolean {
        return !this.exists(p);
    }

    async delete(paths: string | string[]): Promise<boolean> {
        let ok = true;
        for (const p of Array.isArray(paths) ? paths : [paths]) {
            try {
                await fs.promises.unlink(this.path(p));
            } catch {
                ok = false;
            }
        }
        return ok;
    }

    /** copy($from, $to): makes the target's folder like Flysystem. */
    async copy(from: string, to: string): Promise<boolean> {
        const target = this.path(to);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.copyFile(this.path(from), target);
        return true;
    }
    async deleteDirectory(dir: string): Promise<boolean> {
        await fs.promises.rm(this.path(dir), { recursive: true, force: true });
        return true;
    }

    async makeDirectory(dir: string): Promise<boolean> {
        await fs.promises.mkdir(this.path(dir), { recursive: true });
        return true;
    }

    size(p: string): number {
        return fs.statSync(this.path(p)).size;
    }

    lastModified(p: string): number {
        return Math.floor(fs.statSync(this.path(p)).mtimeMs / 1000);
    }

    files(dir = '', recursive = false): string[] {
        const base = this.path(dir);
        if (!fs.existsSync(base)) return [];
        const out: string[] = [];
        const walk = (d: string) => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                const full = path.join(d, e.name);
                if (e.isDirectory()) {
                    if (recursive) walk(full);
                } else out.push(path.relative(this.root, full).split(path.sep).join('/'));
            }
        };
        walk(base);
        return out.sort();
    }

    allFiles(dir = ''): string[] {
        return this.files(dir, true);
    }

    directories(dir = ''): string[] {
        const base = this.path(dir);
        if (!fs.existsSync(base)) return [];
        return fs
            .readdirSync(base, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => path.relative(this.root, path.join(base, e.name)).split(path.sep).join('/'));
    }

    url(p: string): string {
        const base = this.baseUrl ?? `${String(config('app.url', 'http://localhost')).replace(/\/+$/, '')}/storage`;
        return `${base}/${p.replace(/^\/+/, '')}`;
    }

    // ----- test assertions (useful on fakes; harmless on real disks)

    assertExists(paths: string | string[], contents?: string): this {
        for (const p of Array.isArray(paths) ? paths : [paths]) {
            expect(this.exists(p), `Unable to find a file or directory at path [${p}].`);
            if (contents !== undefined) expect(fs.readFileSync(this.path(p), 'utf8') === contents, `File or directory [${p}] was found, but content does not match.`);
        }
        return this;
    }

    assertMissing(paths: string | string[]): this {
        for (const p of Array.isArray(paths) ? paths : [paths]) expect(!this.exists(p), `Found unexpected file or directory at path [${p}].`);
        return this;
    }

    assertDirectoryEmpty(dir: string): this {
        expect(this.allFiles(dir).length === 0, `Directory [${dir}] is not empty.`);
        return this;
    }

    assertCount(dir: string, count: number, recursive = false): this {
        const n = this.files(dir, recursive).length;
        expect(n === count, `There are ${n} files in [${dir}], expected ${count}.`);
        return this;
    }
}

class StorageManager {
    protected disks = new Map<string, LocalDisk>();

    disk(name?: string): LocalDisk {
        const key = name ?? String(config('filesystems.default', 'local'));
        let disk = this.disks.get(key);
        if (!disk) {
            const cfg = (config<Record<string, DiskConfig>>('filesystems.disks') ?? defaultDisks())[key] ?? defaultDisks()[key];
            if (!cfg) throw new Error(`Disk [${key}] does not have a configured driver.`);
            if (cfg.driver !== 'local') throw new Error(`Disk [${key}] uses driver [${cfg.driver}], which is not ported (only local).`);
            disk = new LocalDisk(key, cfg.root ?? path.join(storageRoot(), 'app'), cfg.url ?? null);
            this.disks.set(key, disk);
        }
        return disk;
    }

    /** Swap a disk for an empty temp directory (Storage::fake). */
    fake(name?: string): LocalDisk {
        const key = name ?? String(config('filesystems.default', 'local'));
        const root = fs.mkdtempSync(path.join(os.tmpdir(), `serveros-disk-${key}-`));
        const cfg = (config<Record<string, DiskConfig>>('filesystems.disks') ?? defaultDisks())[key] ?? defaultDisks()[key];
        const disk = new LocalDisk(key, root, cfg?.url ?? null);
        this.disks.set(key, disk);
        return disk;
    }

    /** Storage::build / forget a resolved disk. */
    forgetDisk(name: string): void {
        this.disks.delete(name);
    }

    put(p: string, contents: string | Uint8Array) {
        return this.disk().put(p, contents);
    }
    get(p: string) {
        return this.disk().get(p);
    }
    exists(p: string) {
        return this.disk().exists(p);
    }
    delete(p: string | string[]) {
        return this.disk().delete(p);
    }
    url(p: string) {
        return this.disk().url(p);
    }
}

export const Storage: StorageManager = new Proxy({} as StorageManager, {
    get(_t, prop) {
        const manager = app.make<StorageManager>('filesystem', () => new StorageManager());
        const v = (manager as unknown as Record<string | symbol, unknown>)[prop];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(manager) : v;
    },
});
