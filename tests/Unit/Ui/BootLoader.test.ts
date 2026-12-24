/** The small boot loader shown while repositories load. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import BootLoader from '@/ui/components/dash/BootLoader';

test('it says what is loading, to screen readers too', () => {
    const html = renderToStaticMarkup(createElement(BootLoader, { size: 'sm', label: 'Fetching from GitHub…' }));
    expect(html).toContain('role="status"');
    expect(html).toContain('Fetching from GitHub…');
    expect(html.match(/boot-loader-px/g)).toHaveLength(8);
});
