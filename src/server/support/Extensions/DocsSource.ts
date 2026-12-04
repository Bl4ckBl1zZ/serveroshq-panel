/**
 * App\Support\Extensions\DocsSource and NoDocs: where the docs assistant searches. Bound under
 * `docsSource` (AppServiceProvider binds NoDocs when nothing else does).
 */
import { app } from '@/server/laravel/container';

export interface DocsSource {
    search(question: string, limit: number): { title: string; url: string; body: string }[] | Promise<{ title: string; url: string; body: string }[]>;
}

export class NoDocs implements DocsSource {
    search(): { title: string; url: string; body: string }[] {
        return [];
    }
}

/** app(DocsSource::class). */
export function docsSource(): DocsSource {
    return app.bound('docsSource') ? app.make<DocsSource>('docsSource') : new NoDocs();
}
