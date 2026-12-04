/** tests/Feature/DocsUrlTest.php */
import { expect, test } from 'vitest';
import { hasRoute, route } from '@/server/http/router';
import { DocsUrl } from '@/server/support/Docs/DocsUrl';

test('docs links go to the docs site when the install has one, and to serveros.com’s docs when it doesn’t', () => {
    if (hasRoute('docs.show')) {
        expect(DocsUrl.page('guides', 'api')).toBe(route('docs.show', ['guides', 'api']));
    }

    // The panel registers no docs routes of its own (a package's docs site would): with none, serveros.com's.
    expect(hasRoute('docs.show')).toBe(false);
    expect(DocsUrl.page('guides', 'api')).toBe('https://docs.serveros.com/guides/api');
});
