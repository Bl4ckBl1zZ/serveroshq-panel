/**
 * App\Support\Deploys\ImageDeploy (app/Support/Deploys/ImageDeploy.php): an app deployed
 * from an image instead of a repository (a one-line Dockerfile, `FROM <image>@<digest>`).
 *
 * The job sends a one-line Dockerfile, so the daemon makes a release from it like any built
 * app: health checked, swapped in without downtime, kept for rolling back. The release is named
 * by the digest, so each new image is a new version and an older one can be gone back to.
 */
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { blank } from '@/server/laravel/validation/support';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { ImageReference } from '@/server/support/Images/ImageReference';
import { AppReleases } from './AppReleases';
import { DeployRequest } from './DeployRequest';
import { truthy } from './php';
import { SettingNames } from './SettingNames';

type Bag = Record<string, unknown>;

const specOf = (job: DaemonJob): Bag => (((job.command as Bag | null)?.job ?? {}) as Bag);

const DOCKERFILE = 'Dockerfile';

// PCRE's `\n?$` (no D modifier) takes up to two trailing newlines.
const FROM = /^FROM (\S+)@(sha256:[a-f0-9]{64})\n{0,2}$/;

/** `(array) $value` for what json gives: a list or an object stay, a scalar becomes a one-item list. */
function asArray(value: unknown): Record<string, unknown> | unknown[] {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value as Record<string, unknown> | unknown[];
    return [value];
}

export const ImageDeploy = {
    DOCKERFILE,

    /** The image a deploy job runs, when it's one of these. */
    of(job: Record<string, unknown>): { reference: ImageReference; digest: string } | null {
        if (!blank(job.repo) || !blank(job.compose_file) || (job.dockerfile ?? null) !== DOCKERFILE) return null;
        const files = asArray(job.files);
        const from = Array.isArray(files) ? undefined : files[DOCKERFILE];
        const m = typeof from === 'string' ? FROM.exec(from) : null;
        if (Object.keys(files).length !== 1 || m === null) return null;
        const reference = ImageReference.parse(m[1]);

        return reference === null ? null : { reference, digest: m[2] };
    },

    /** Whether a deploy job made an app: built from a repository, or from an image. */
    isApp(job: Record<string, unknown>): boolean {
        return !blank(job.repo) || ImageDeploy.of(job) !== null;
    },

    /** The release name for an image: the first 40 hex digits of its digest. */
    commitOf(digest: string): string {
        return digest.replace(/^sha256:/, '').slice(0, 40);
    },
    job(data: Bag, image: ImageReference, digest: string, env: Record<string, string>): Bag {
        const health = String(data.health_path ?? '').trim();

        return {
            type: 'deploy',
            service: data.service,
            repo: '',
            commit: ImageDeploy.commitOf(digest),
            files: { [DOCKERFILE]: `FROM ${image.pullName()}@${digest}\n` },
            dockerfile: DOCKERFILE,
            env,
            health: health === '' ? null : { path: health, expected_status: 200, timeout_secs: 30, retries: 5 },
            domains: DeployRequest.domains((data.domain ?? null) as string | null, truthy(data.wildcard ?? false)),
            port: Math.trunc(Number(data.port)),
        };
    },

    /** The same deploy with a newer image of the same tag. */
    withDigest(job: Bag, digest: string): Bag | null {
        const found = ImageDeploy.of(job);
        if (found === null) return null;

        return { ...job, commit: ImageDeploy.commitOf(digest), files: { [DOCKERFILE]: `FROM ${found.reference.pullName()}@${digest}\n` } };
    },

    /** The image the app's live release runs: the release the machine runs now, or its last image deploy when the machine hasn't said yet. */
    async live(machine: Machine, app: string): Promise<{ reference: ImageReference; digest: string; job: DaemonJob } | null> {
        const live = (await AppReleases.live(machine))[app] ?? null;
        const deploys = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app).where('state', 'succeeded').latest().limit(30).get();
        const job = (live === null ? undefined : deploys.find((d) => String(specOf(d).commit ?? '').startsWith(live))) ?? deploys[0] ?? null;
        const found = job === null ? null : ImageDeploy.of(specOf(job));

        return found === null ? null : { ...found, job: job! };
    },

    /** The image a release container runs, by its name (serveros-web-...). */
    async ofContainer(machine: Machine, name: string): Promise<{ app: string; reference: ImageReference; digest: string } | null> {
        const release = AppReleases.parse(name);
        if (release === null) return null;
        const job =
            (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', release.app).where('state', 'succeeded').latest().limit(30).get()).find((d) =>
                String(specOf(d).commit ?? '').startsWith(release.commit),
            ) ?? null;
        const found = job === null ? null : ImageDeploy.of(specOf(job));

        return found === null ? null : { app: release.app, ...found };
    },

    /** Settings for the app, from `KEY=value` lines. */
    env(lines: string | null, field = 'extra_env'): Record<string, string> {
        const env: Record<string, string> = {};
        (lines ?? '').split(/\r\n|\n|\r/).forEach((raw, number) => {
            const line = raw.trim();
            if (line === '' || line.startsWith('#')) return;
            const at = line.indexOf('=');
            const key = (at === -1 ? line : line.slice(0, at)).trim();
            if (at === -1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
                throw ValidationException.withMessages({ [field]: [__('Line :line should look like KEY=value.', { line: number + 1 })] });
            }
            if (SettingNames.refused(key)) {
                throw ValidationException.withMessages({ [field]: [SettingNames.reason(key)] });
            }
            // An own key, so a setting named `__proto__` is kept like any other.
            Object.defineProperty(env, key, { value: line.slice(at + 1).trim(), writable: true, enumerable: true, configurable: true });
        });

        return env;
    },
};
