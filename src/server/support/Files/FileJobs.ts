/**
 * App\Support\Files\FileJobs (app/Support/Files/FileJobs.php): the file browser's
 * daemon jobs, and the folders on a machine it offers to open.
 */
import { decryptString, encryptString } from '@/server/laravel/encrypter';
import { intval, rtrim, strval } from '@/server/laravel/php';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';

type Bag = Record<string, unknown>;

export interface Place {
    label: string;
    path: string;
}

function isBag(value: unknown): value is Bag {
    return value !== null && typeof value === 'object';
}

function values(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return isBag(value) ? Object.values(value) : [];
}

/** PHP strcasecmp(): ASCII case folding, byte order. */
function strcasecmp(a: string, b: string): number {
    const fold = (s: string) => Buffer.from(s.replace(/[A-Z]/g, (c) => c.toLowerCase()));
    return Buffer.compare(fold(a), fold(b));
}

const SYSTEM_ROOTS = ['/etc', '/proc', '/sys', '/dev', '/run', '/var/run', '/boot', '/root', '/bin', '/sbin', '/lib', '/lib64', '/usr', '/var/lib/docker/containers'];

export class FileJobs {
    static readonly OPS: Record<string, string[]> = {
        list: ['file_list', 'list_dir'],
        read: ['file_read', 'read_file'],
        write: ['file_write', 'write_file'],
        delete: ['file_delete', 'delete_file'],
    };

    static readonly KINDS = ['file_list', 'file_read', 'file_write', 'file_delete'];

    static readonly APPS_DIR = '/var/lib/serveros/apps';

    static readonly MAX_WRITE_BYTES = 512 * 1024;

    static readonly MAX_READ_BYTES = 2 * 1024 * 1024;

    static readonly JOBS_DIR = '/var/lib/serveros/jobs';

    static seal(job: DaemonJob, result: Bag): Bag {
        if (job.kind !== 'file_read' || typeof result.content_b64 !== 'string') return result;

        return { size: intval(result.size ?? 0), sealed: encryptString(result.content_b64) };
    }

    static async forgetContent(job: DaemonJob): Promise<void> {
        const command = job.command as Bag | null;
        const spec = command?.job;
        if (job.kind !== 'file_write' || !isBag(spec) || spec.content_b64 === undefined || spec.content_b64 === null) return;

        const { content_b64: _content, ...rest } = spec;
        await job.forceFill({ command: { ...command, job: rest } }).save();
    }

    static async deliver(job: DaemonJob): Promise<Bag | null> {
        const result = (job.result as Bag | null) ?? null;
        if (job.kind !== 'file_read' || typeof result?.sealed !== 'string') return result;

        await job.forceFill({ result: { size: result.size ?? null, delivered: true } }).save();

        return { size: result.size ?? null, content_b64: decryptString(result.sealed) };
    }

    static async places(machine: Machine): Promise<Place[]> {
        const places = new Map<string, Place>();
        for (const service of values((machine.inventory as Bag | null)?.services ?? [])) {
            if (!isBag(service)) continue;
            for (const place of await FileJobs.placesFor(machine, service)) {
                if (!places.has(place.path)) places.set(place.path, place);
            }
        }

        return [...places.values()].sort((a, b) => strcasecmp(a.label, b.label));
    }

    static async placesFor(machine: Machine, service: Bag): Promise<Place[]> {
        const release = AppReleases.parse((service.name ?? null) as string | null);
        if (release !== null && ((await AppReleases.live(machine))[release.app] ?? null) !== null) {
            return [{ label: release.app, path: `${FileJobs.APPS_DIR}/${FileJobs.folderName(release.app)}` }];
        }
        const details = isBag(service.details) ? service.details : {};
        if ((details.managed ?? null) !== 'true') return [];

        const name = ServiceLabels.display(machine, service);
        const created = (service.origin ?? null) === 'created';
        const places: Place[] = [];
        const add = (label: string, path: unknown): void => {
            if (typeof path === 'string' && FileJobs.openable(path) && !places.some((place) => place.path === rtrim(path, '/'))) {
                places.push({ label, path: rtrim(path, '/') });
            }
        };

        if (created) {
            if (typeof service.working_dir === 'string' && service.working_dir.startsWith(`${FileJobs.JOBS_DIR}/`)) {
                add(`${name} · compose files`, service.working_dir);
            }
        } else {
            add(name, service.working_dir ?? null);
            add(`${name} · data`, service.data_dir ?? null);
        }

        if (strval(service.key ?? '').startsWith('docker:')) {
            for (const mount of strval(details.mounts ?? '').split(', ')) {
                const at = mount.lastIndexOf(':');
                if (at !== -1) add(`${name} · ${mount.slice(at + 1)}`, mount.slice(0, at));
            }
        }

        return places;
    }

    private static openable(path: string): boolean {
        const trimmed = rtrim(path, '/');
        if (!trimmed.startsWith('/') || trimmed.includes('/..')) return false;
        for (const system of SYSTEM_ROOTS) {
            if (trimmed === system || trimmed.startsWith(`${system}/`) || system.startsWith(`${trimmed}/`)) return false;
        }

        return true;
    }

    private static folderName(app: string): string {
        return app.replace(/[^A-Za-z0-9_-]/g, '-');
    }
}
