/**
 * The `local` disk's upload route: Laravel's Illuminate\Filesystem\ReceiveFile behind
 * `PUT storage/{path}` (storage.local.upload), for Storage::disk('local')->temporaryUploadUrl().
 */
import { hasValidRelativeSignature } from '@/server/laravel/url';
import { isProduction } from '@/server/laravel/validation/Validator';
import { Storage } from '@/server/storage';
import { abort, noContent } from '../responses';
import type { Handler } from '../types';
import { diskPath, truthy } from './storageLocal';

export const routeKey = 'storage.local.upload';

export const handler: Handler = async (req, params) => {
    if (!(truthy(req.queryParam<string | null>('upload', null)) && hasValidRelativeSignature(req))) abort(isProduction() ? 404 : 403);

    const file = diskPath(String(params.path ?? ''));
    if (file === null) abort(404);
    await Storage.disk('local').put(file, req.getContent());

    return noContent();
};
