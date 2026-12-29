/**
 * App\Http\Controllers\Api\GitSourceController (app/Http/Controllers/Api/GitSourceController.php):
 * serves an uploaded project's bare repository over Git's smart HTTP, for fetching only, while
 * it lasts. The token in the address is the secret.
 *
 *   __invoke  GET|POST|HEAD api/deploy-sources/{token}.git/{path}  deploy-sources.git
 */
import { spawn } from 'node:child_process';
import { DeploySource } from '@/server/models/DeploySource';
import fs from 'node:fs';
import { abort, abortIf, abortUnless, StreamedResponse } from '../../responses';
import type { Handler } from '../../types';

export const __invoke: Handler = async (req) => {
    const token = req.routeParameter<string>('token');
    const path = req.routeParameter<string>('path');
    const source = await DeploySource.query().where('token', token).first();
    abortIf(source === null || !source.usable() || !isDirectory(source.repoPath()), 404);

    const fetching = (path === 'info/refs' && req.isMethod('GET') && req.query.service === 'git-upload-pack') || (path === 'git-upload-pack' && req.isMethod('POST'));
    abortUnless(fetching, 403);

    const env: Record<string, string> = {
        GIT_PROJECT_ROOT: source!.directory(),
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: '/repo.git/' + path,
        REQUEST_METHOD: req.method,
        QUERY_STRING: req.url.search.replace(/^\?/, ''),
        CONTENT_TYPE: req.header('Content-Type') ?? '',
        HTTP_CONTENT_ENCODING: req.header('Content-Encoding') ?? '',
        GIT_PROTOCOL: req.header('Git-Protocol') ?? '',
        REMOTE_ADDR: req.ip(),
        PATH: process.env.PATH ?? '',
    };

    const child = spawn('git', ['http-backend'], { cwd: source!.directory(), env: env as NodeJS.ProcessEnv, stdio: 'pipe' });
    // Git missing, or killed: only this request fails. An unhandled 'error' would take the process down.
    let failure: Error | null = null;
    const failed = new Promise<never>((_resolve, reject) => {
        child.on('error', (error: Error) => {
            failure = error;
            reject(error);
        });
    });
    failed.catch(() => undefined);
    // http-backend can stop reading before the body ends (EPIPE); what it wrote still stands.
    child.stdin.on('error', () => undefined);
    child.stdin.end(req.getContentBytes());
    child.stderr.resume();

    // The CGI headers, then the body as it comes.
    let read: Awaited<ReturnType<typeof readHeaders>>;
    try {
        read = await Promise.race([readHeaders(child.stdout), failed]);
    } catch {
        child.kill();
        abort(500);
    }
    if (failure !== null) abort(500);
    const { status, headers, rest } = read;
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            if (rest.length > 0) controller.enqueue(new Uint8Array(rest));
            child.on('error', (error: Error) => controller.error(error));
            // A slow machine holds git back, rather than filling memory with the rest of the repository.
            child.stdout.on('data', (chunk: Buffer) => {
                controller.enqueue(new Uint8Array(chunk));
                if ((controller.desiredSize ?? 0) <= 0) child.stdout.pause();
            });
            child.stdout.on('error', (error: Error) => controller.error(error));
            if (child.stdout.readableEnded) {
                controller.close();
                return;
            }
            child.stdout.on('end', () => controller.close());
            child.stdout.resume();
        },
        pull() {
            child.stdout.resume();
        },
        cancel() {
            child.kill();
        },
    });

    return new StreamedResponse(stream, status, headers);
};

function isDirectory(path: string): boolean {
    try {
        return fs.statSync(path).isDirectory();
    } catch {
        return false;
    }
}

function readHeaders(stdout: NodeJS.ReadableStream): Promise<{ status: number; headers: Record<string, string>; rest: Buffer }> {
    return new Promise((resolve, reject) => {
        let buffered = Buffer.alloc(0);
        const finish = (body: Buffer, rest: Buffer): void => {
            stdout.off('data', onData);
            stdout.off('end', onEnd);
            stdout.pause();
            let status = 200;
            const headers: Record<string, string> = {};
            for (const line of body.toString('latin1').split(/\r?\n/)) {
                if (line.trim() === '') continue;
                const at = line.indexOf(':');
                const name = (at === -1 ? line : line.slice(0, at)).trim();
                const value = at === -1 ? '' : line.slice(at + 1).trim();
                if (name.toLowerCase() === 'status') status = parseInt(value, 10) || 0;
                else headers[name] = value;
            }
            resolve({ status, headers, rest });
        };
        const onData = (chunk: Buffer): void => {
            buffered = Buffer.concat([buffered, chunk]);
            const crlf = buffered.indexOf('\r\n\r\n');
            const lf = buffered.indexOf('\n\n');
            const ends = [crlf === -1 ? null : [crlf, 4], lf === -1 ? null : [lf, 2]].filter((v): v is number[] => v !== null).sort((a, b) => a[0] - b[0]);
            if (ends.length > 0) {
                const [at, length] = ends[0];
                finish(buffered.subarray(0, at), buffered.subarray(at + length));
            }
        };
        const onEnd = (): void => finish(buffered, Buffer.alloc(0));
        stdout.on('data', onData);
        stdout.on('end', onEnd);
        stdout.on('error', reject);
    });
}
