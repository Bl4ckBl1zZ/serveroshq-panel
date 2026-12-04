/** App\Support\Docs\DocsUrl: the docs site when the install has one (a package's), else serveros.com's. */
import { hasRoute, route } from '@/server/http/router';

export const DocsUrl = {
    PUBLIC: 'https://docs.serveros.com',

    home(): string {
        return hasRoute('docs.index') ? route('docs.index').replace(/\/+$/, '') : DocsUrl.PUBLIC;
    },

    page(section: string, page: string): string {
        return hasRoute('docs.show') ? route('docs.show', [section, page]) : `${DocsUrl.PUBLIC}/${rawurlencode(section)}/${rawurlencode(page)}`;
    },
};

/** PHP rawurlencode (RFC 3986: only A-Z a-z 0-9 - _ . ~ stay). */
function rawurlencode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}
