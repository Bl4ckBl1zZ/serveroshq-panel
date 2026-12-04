/** tests/Feature/DocsImageVersionsTest.php */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { expect, test } from 'vitest';
import { publicPath } from '@/server/laravel/paths';
import { DocsMarkdown } from '@/server/support/Docs/DocsMarkdown';

test('our own images get a version from their contents, so a retaken screenshot is never served from a cache', () => {
    const html = DocsMarkdown.render('![Logo](/images/email/logo.png)');
    const version = crypto.createHash('md5').update(fs.readFileSync(publicPath('images/email/logo.png'))).digest('hex').slice(0, 8);

    expect(html).toContain(`src="/images/email/logo.png?v=${version}"`);
});

test('other images are left as they are', () => {
    expect(DocsMarkdown.render('![x](https://example.com/a.png)')).toContain('src="https://example.com/a.png"');
    expect(DocsMarkdown.render('![x](/images/docs/missing.webp)')).toContain('src="/images/docs/missing.webp"');
    expect(DocsMarkdown.render('![x](/images/email/logo.png?v=1)')).toContain('src="/images/email/logo.png?v=1"');
    expect(DocsMarkdown.render('![x](//cdn.example.com/a.png)')).toContain('src="//cdn.example.com/a.png"');
});
