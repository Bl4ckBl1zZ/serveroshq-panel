/**
 * App\Models\DaemonRelease (app/Models/DaemonRelease.php), table `daemon_releases`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { config } from '@/server/laravel/config';

export interface DaemonReleaseAttributes {
    id: number;
    version: string;
    arch: string;
    channel: string;
    sha256: string;
    signature: string;
    min_from: string | null;
    notes_url: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface DaemonRelease extends DaemonReleaseAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class DaemonRelease extends Model {
    static override table = 'daemon_releases';
    static override phpClass = 'App\\Models\\DaemonRelease';
    static override fillable = ['version', 'arch', 'channel', 'sha256', 'signature', 'min_from', 'notes_url'];

    static readonly ARCHES = ['amd64', 'arm64'] as const;
    static readonly CHANNELS = ['stable', 'canary'] as const;

    /** The release arch for what a machine reports (`uname -m`). */
    static arch(reported: string): string | null {
        switch (reported.toLowerCase()) {
            case 'x86_64':
            case 'amd64':
                return 'amd64';
            case 'aarch64':
            case 'arm64':
                return 'arm64';
            default:
                return null;
        }
    }

    static async latest(channel: string, arch: string): Promise<DaemonRelease | null> {
        const channels = channel === 'canary' ? [...DaemonRelease.CHANNELS] : ['stable'];
        const releases = await DaemonRelease.query().where('arch', arch).whereIn('channel', channels).get();
        // PHP's sort is stable too, so equal versions keep their query order.
        releases.sort((a, b) => DaemonRelease.compare(b.version, a.version));
        return releases[0] ?? null;
    }

    /** Semver order (-1, 0, 1), pre-releases below their release; build metadata ignored. */
    static compare(a: string, b: string): number {
        const split = (version: string): [number[], string | null] => {
            const v = version.trim().replace(/^v+/, '').split('+')[0];
            const dash = v.indexOf('-');
            const core = dash === -1 ? v : v.slice(0, dash);
            const pre = dash === -1 ? null : v.slice(dash + 1);
            const parts = core.split('.');
            while (parts.length < 3) parts.push('0');
            return [parts.map(phpInt), pre];
        };
        const [coreA, preA] = split(a);
        const [coreB, preB] = split(b);
        const order = compareArrays(coreA, coreB);
        if (order !== 0) return order;
        if (preA === null || preB === null) return (preA === null ? 1 : 0) - (preB === null ? 1 : 0);
        const partsA = preA.split('.');
        const partsB = preB.split('.');
        for (let i = 0; i < partsA.length; i++) {
            if (i >= partsB.length) return 1;
            const part = partsA[i];
            const other = partsB[i];
            const digits = (s: string) => /^\d+$/.test(s);
            let o: number;
            if (digits(part) && digits(other)) o = Math.sign(Number(part) - Number(other));
            else if (digits(part)) o = -1;
            else if (digits(other)) o = 1;
            else o = part < other ? -1 : part > other ? 1 : 0;
            if (o !== 0) return o;
        }
        return partsA.length < partsB.length ? -1 : 0;
    }

    static fileName(version: string, arch: string): string {
        return `serverosd-${version}-linux-${arch}`;
    }

    static path(version: string, file: string | null = null): string {
        return String(config('daemon.releases_path') ?? '').replace(/\/+$/, '') + `/${version}` + (file === null ? '' : `/${file}`);
    }

    binaryIsServed(): boolean {
        const file = DaemonRelease.path(this.version, DaemonRelease.fileName(this.version, this.arch));
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
        const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        return this.sha256.toLowerCase() === hash;
    }

    static async publishStableVersion(): Promise<string | null> {
        const version = (await DaemonRelease.latest('stable', 'amd64'))?.version ?? null;
        if (version !== null) {
            const dir = String(config('daemon.releases_path') ?? '').replace(/\/+$/, '') + '/stable';
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
            fs.writeFileSync(`${dir}/VERSION`, version + '\n');
        }
        return version;
    }

    toCandidate(): { version: string; url: string; sha256: string; signature: string; channel: string; min_from: string | null; notes_url: string | null } {
        return {
            version: this.version,
            url: String(config('daemon.releases_url') ?? '').replace(/\/+$/, '') + `/${this.version}/` + DaemonRelease.fileName(this.version, this.arch),
            sha256: this.sha256,
            signature: this.signature,
            channel: this.channel,
            min_from: this.min_from,
            notes_url: this.notes_url,
        };
    }
}

/** PHP (int) of a version part: leading digits, else 0. */
function phpInt(s: string): number {
    const m = /^\s*[+-]?\d+/.exec(s);
    return m ? Number(m[0]) : 0;
}

/** PHP `<=>` on two int arrays of the same length. */
function compareArrays(a: number[], b: number[]): number {
    if (a.length !== b.length) return a.length < b.length ? -1 : 1;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return 0;
}
