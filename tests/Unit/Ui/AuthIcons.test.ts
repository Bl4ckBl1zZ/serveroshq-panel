import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import * as auth from '@/ui/lib/solarAuthIcons';
import * as panel from '@/ui/lib/solarIcons';

test('the small sign-in set preserves the shared icons, their accessibility and sizing', () => {
    const names = ['SolarEye', 'SolarEyeOff', 'SolarKeyRound'] as const;
    expect(Object.keys(auth).sort()).toEqual([...names, 'icon']);
    for (const name of names) {
        expect(auth[name]).toBe(panel[name]);
        const svg = renderToStaticMarkup(createElement(auth[name], { size: 19, className: 'mark' }));
        expect(svg).toContain('aria-hidden="true"');
        expect(svg).toContain('width="19"');
        expect(svg).toContain('class="mark"');
        expect(svg).toContain('<path');
    }
});
