/** tests/Feature/DocsVideosTest.php */
import { expect, it } from 'vitest';
import { DocsMarkdown } from '@/server/support/Docs/DocsMarkdown';

it('plays a video file written like an image', () => {
    const html = DocsMarkdown.render('![The new themes](/storage/blog/themes.mp4)');

    expect(html).toContain('<video src="/storage/blog/themes.mp4" controls playsinline preload="metadata" aria-label="The new themes"></video>');
    expect(html).not.toContain('<img');
});

it('knows a video by its extension, whatever the case or query string', () => {
    expect(DocsMarkdown.render('![](https://cdn.example.com/a.WEBM?x=1)')).toContain('<video src="https://cdn.example.com/a.WEBM?x=1"');
    expect(DocsMarkdown.render('![](/storage/changelog/b.mov)')).toContain('<video');
    expect(DocsMarkdown.render('![](/storage/blog/c.png)')).toContain('<img src="/storage/blog/c.png"');
});

it('never plays an unsafe link', () => {
    const html = DocsMarkdown.render('![](javascript:alert(1)//a.mp4)');
    expect(html).not.toContain('<video');
    expect(html).not.toContain('javascript:');
});
