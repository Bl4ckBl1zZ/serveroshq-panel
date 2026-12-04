/**
 * HasStatusBranding::storeBrandingImage() (app/Models/Concerns/HasStatusBranding.php), shared by
 * StatusPage and WorkspaceStatusPage: the upload goes to the public disk under status-pages/,
 * then the column points at it and the previous image is deleted.
 */
import type { UploadedFile } from '@/server/http/Request';
import { Str } from '@/server/laravel/str';
import { inspectFile } from '@/server/laravel/validation/files';
import type { Model } from '@/server/orm/Model';
import { Storage } from '@/server/storage';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export async function storeBrandingImage(page: Model, column: string, file: UploadedFile): Promise<void> {
    const previous = page.getAttribute(column);

    const extension = (await inspectFile(file)).extension;
    const path = await Storage.disk('public').putFileAs('status-pages', file, Str.random(40) + (extension ? `.${extension}` : ''));
    if (!path) {
        throw new RuntimeException('Couldn’t save the image.');
    }

    await page.forceFill({ [column]: path }).save();

    if (previous !== null && previous !== undefined) {
        await Storage.disk('public').delete(String(previous));
    }
}
