/**
 * App\Http\Controllers\Api\DaemonReleaseController (app/Http/Controllers/Api/DaemonReleaseController.php):
 * daemon releases. CI uploads the files and registers each release with the deploy token
 * (Bearer SERVEROS_DEPLOY_TOKEN); daemons and the installer read the latest one.
 *
 *   latest  GET  api/daemon/releases/latest?channel=&arch=&version=
 *   upload  PUT  api/daemon/releases/{version}/{file}   serverosd-<version>-linux-<arch> or SHA256SUMS
 *   store   POST api/daemon/releases                    a stable one is offered to machines straight away
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '@/server/laravel/config';
import { defer } from '@/server/laravel/defer';
import { Rule } from '@/server/laravel/validation';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';
import { abort, abortIf, abortUnless, json } from '../../responses';
import type { Request } from '../../Request';
import type { Handler } from '../../types';

const VERSION = /^v?\d+\.\d+\.\d+([-+][0-9A-Za-z.\-+]+)?\n?$/;

const MAX_FILE = 64 * 1024 * 1024;

function authorizeDeploy(req: Request): void {
    const token = String(config('daemon.deploy_token') ?? '');
    const given = Buffer.from(String(req.bearerToken() ?? ''));
    const known = Buffer.from(token);
    abortIf(token === '' || known.length !== given.length || !timingSafeEqual(known, given), 401);
}

export const latest: Handler = async (req) => {
    const asked = req.queryParam<unknown>('channel');
    const channel = typeof asked === 'string' && (DaemonRelease.CHANNELS as readonly string[]).includes(asked) ? asked : 'stable';
    const reported = req.queryParam<unknown>('arch', '');
    const arch = DaemonRelease.arch(typeof reported === 'string' ? reported : '');
    abortIf(arch === null, 404);

    const version = req.queryParam<unknown>('version');
    const release =
        typeof version === 'string' && version !== ''
            ? await DaemonRelease.query().where('arch', arch).where('version', version).first()
            : await DaemonRelease.latest(channel, arch as string);
    abortIf(release === null, 404);

    return json(release!.toCandidate());
};

export const upload: Handler = async (req) => {
    authorizeDeploy(req);
    const version = String(req.routeParameter('version'));
    const file = String(req.routeParameter('file'));
    abortUnless(VERSION.test(version), 422, 'That isn’t a version.');
    const binary = DaemonRelease.ARCHES.some((arch) => file === DaemonRelease.fileName(version, arch));
    abortUnless(binary || file === 'SHA256SUMS', 422, 'Upload serverosd-<version>-linux-<arch> or SHA256SUMS.');

    const body = req.getContentBytes();
    abortIf(body.length === 0, 422, 'The file was empty.');
    if (body.length > MAX_FILE) abort(413);

    const target = DaemonRelease.path(version, file);
    if (!fs.existsSync(path.dirname(target)) || !fs.statSync(path.dirname(target)).isDirectory()) {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
    }
    fs.writeFileSync(`${target}.part`, body);
    fs.renameSync(`${target}.part`, target);
    fs.chmodSync(target, 0o644);

    return json({ file, size: body.length, sha256: createHash('sha256').update(body).digest('hex') }, 201);
};

export const store: Handler = async (req) => {
    authorizeDeploy(req);

    const data = await req.validate({
        version: ['required', 'string', 'max:40', 'regex:/^v?\\d+\\.\\d+\\.\\d+([-+][0-9A-Za-z.\\-+]+)?$/'],
        arch: ['required', Rule.in([...DaemonRelease.ARCHES])],
        channel: ['required', Rule.in([...DaemonRelease.CHANNELS])],
        sha256: ['required', 'string', 'regex:/^[0-9a-f]{64}$/i'],
        signature: ['required', 'string', 'max:200'],
        min_from: ['nullable', 'string', 'max:40'],
        notes_url: ['nullable', 'url', 'max:255'],
    });

    const candidate = new DaemonRelease(data);
    if (!candidate.binaryIsServed()) {
        return json(
            { errors: { sha256: [`Upload ${DaemonRelease.fileName(String(data.version), String(data.arch))} first: it isn’t here, or its checksum doesn’t match.`] } },
            422,
        );
    }

    const release = await DaemonRelease.query().updateOrCreate({ version: data.version, arch: data.arch }, data);
    await DaemonRelease.publishStableVersion();

    if (release.channel === 'stable') {
        const arch = release.arch;
        await defer(() => DaemonUpdates.make().push(arch));
    }

    return json(release.toCandidate(), release.wasRecentlyCreated ? 201 : 200);
};
