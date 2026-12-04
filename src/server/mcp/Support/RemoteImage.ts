/**
 * App\Mcp\Support\RemoteImage: downloads a picture a tool was given by URL (machine, service and
 * status page icons), pinned to the address HostResolver approved, with a size cap while it
 * downloads. Only PNG, JPEG, WebP and GIF, at most 4000x4000. The file comes back in memory as an
 * upload (PHP writes a temporary file).
 *
 *   const file = await new RemoteImage().fetch('https://example.com/logo.png');
 */
import type { UploadedFile } from '@/server/http/Request';
import { CURLOPT_RESOLVE, Http, type Response } from '@/server/httpClient';
import { inspectFile } from '@/server/laravel/validation/files';
import { ToolError } from '@/server/mcp/ToolError';
import { HostResolver, hostResolver } from '@/server/support/Monitors/HostResolver';

const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

export class RemoteImage {
    static readonly MAX_BYTES = 2 * 1024 * 1024;

    constructor(private readonly resolver: HostResolver = hostResolver()) {}

    async fetch(url: string, maxBytes = RemoteImage.MAX_BYTES): Promise<UploadedFile> {
        let parts: URL | null = null;
        try {
            parts = new URL(url);
        } catch {
            parts = null;
        }
        const host = parts?.hostname ?? '';
        if (parts === null || host === '' || parts.protocol !== 'https:' || parts.username !== '' || parts.password !== '') {
            throw new ToolError('Give the image as a public https:// URL.');
        }
        const addresses = await this.resolver.resolve(host);
        if (addresses.length === 0) {
            throw new ToolError('That address isn’t reachable from ServerOS, or points into a private network.');
        }
        const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];
        const port = parts.port !== '' ? parts.port : '443';
        const tooBig = () => new ToolError(`The image must be under ${Math.round(maxBytes / 1024 / 1024)} MB.`);

        let response: Response;
        try {
            response = await Http.timeout(10)
                .withHeaders({ 'User-Agent': 'ServerOS-MCP/1.0', Accept: 'image/png,image/jpeg,image/webp,image/gif' })
                .withOptions({
                    allow_redirects: false,
                    curl: { [CURLOPT_RESOLVE]: [`${host}:${port}:${ip}`] },
                    progress: (total: number, downloaded: number) => {
                        if (total > maxBytes || downloaded > maxBytes) throw tooBig();
                    },
                })
                .get(url);
        } catch (e) {
            for (let cause: unknown = e; cause !== null && cause !== undefined; cause = (cause as { cause?: unknown; previous?: unknown }).cause ?? (cause as { previous?: unknown }).previous) {
                if (cause instanceof ToolError) throw cause;
            }
            throw new ToolError(`Couldn’t download ${url}.`);
        }
        if (!response.successful()) {
            throw new ToolError(`Downloading ${url} answered ${response.status()}` + (response.redirect() ? ' (a redirect: use the final address)' : '') + '.');
        }

        const body = new Uint8Array(response.bytes());
        if (body.length === 0 || body.length > maxBytes) throw tooBig();
        const info = await inspectFile({ name: 'icon', type: '', size: body.length, arrayBuffer: async () => body.slice().buffer });
        const extension = TYPES[info.mimeType];
        if (extension === undefined || info.dimensions === null) {
            throw new ToolError('That isn’t a PNG, JPEG, WebP or GIF image. (SVGs aren’t accepted: they can carry scripts.)');
        }
        if (info.dimensions[0] > 4000 || info.dimensions[1] > 4000) {
            throw new ToolError('The image is too big: at most 4000×4000 pixels.');
        }

        return {
            name: `icon.${extension}`,
            type: info.mimeType,
            size: body.length,
            arrayBuffer: async () => body.slice().buffer,
            text: async () => Buffer.from(body).toString(),
            extension: () => extension,
        };
    }
}
