/**
 * App\Support\Images\ImageReference (app/Support/Images/ImageReference.php): an image
 * reference as Docker reads one: `postgres:16` is docker.io/library/postgres, tag 16;
 * `ghcr.io/acme/app` is ghcr.io, acme/app, tag latest.
 */
import { trim } from '@/server/laravel/php';
import { ContainerRegistry } from '@/server/models/ContainerRegistry';

export class ImageReference {
    private constructor(
        readonly registry: string,
        readonly repository: string,
        readonly tag: string,
    ) {}

    static parse(reference: string): ImageReference | null {
        reference = trim(reference);
        if (reference === '' || Buffer.byteLength(reference) > 512 || reference.includes('@') || reference.startsWith('sha256:')
            || !/^[a-z0-9._/:-]+$/i.test(reference)) {
            return null;
        }

        const slash = reference.lastIndexOf('/');
        const last = slash === -1 ? reference : reference.slice(slash + 1);
        const colon = last.lastIndexOf(':');
        const tag = colon === -1 ? 'latest' : last.slice(colon + 1);
        let name = colon === -1 ? reference : reference.slice(0, reference.length - last.length + colon);

        let registry: string = ContainerRegistry.DOCKER_HUB;
        const at = name.indexOf('/');
        if (at !== -1) {
            const first = name.slice(0, at);
            if (first.includes('.') || first.includes(':') || first === 'localhost') {
                registry = first.toLowerCase();
                name = name.slice(at + 1);
            }
        }
        registry = String(ContainerRegistry.normalizeHost(registry));
        if (registry === ContainerRegistry.DOCKER_HUB && !name.includes('/')) {
            name = `library/${name}`;
        }
        if (tag === '' || name === '' || !/^\w[\w.-]{0,127}$/.test(tag)) {
            return null;
        }

        return new ImageReference(registry, name.toLowerCase(), tag);
    }

    /** Where the registry's API is: Docker Hub's isn't at docker.io. */
    apiHost(): string {
        return this.registry === ContainerRegistry.DOCKER_HUB ? 'registry-1.docker.io' : this.registry;
    }

    /** The full name to pull: docker.io/library/postgres:16. */
    pullName(): string {
        return `${this.registry}/${this.repository}:${this.tag}`;
    }

    /** The name as people write it: postgres:16, ghcr.io/acme/app:1. */
    display(): string {
        const name = this.registry === ContainerRegistry.DOCKER_HUB ? this.repository.replace(/^library\//, '') : `${this.registry}/${this.repository}`;
        return `${name}:${this.tag}`;
    }

    /** Whether a registry digest Docker keeps for an image (`postgres@sha256:…`) is this repository's. */
    owns(repoDigest: string): boolean {
        const at = repoDigest.lastIndexOf('@');
        if (at === -1) return false;
        const other = ImageReference.parse(repoDigest.slice(0, at) + ':x');
        return other !== null && other.registry === this.registry && other.repository === this.repository;
    }

    /** The sha256 digests among Docker's registry digests for an image that belong to this repository. */
    digestsIn(repoDigests: string[]): string[] {
        const out: string[] = [];
        for (const digest of repoDigests) {
            const m = /@(sha256:[a-f0-9]{64})$/.exec(digest);
            if (this.owns(digest) && m) out.push(m[1]);
        }
        return [...new Set(out)];
    }
}
