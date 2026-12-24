/** Logos of services: hovering one gives the service's own name, not the brand's. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import LogoStack from '@/ui/components/dash/LogoStack';
import MachineLogoStack from '@/ui/components/machines/MachineLogoStack';

const brandTitle = /<title>|title="/;

test('a logo with a title gets the tooltip and drops the brand’s title', () => {
    const plain = renderToStaticMarkup(createElement(LogoStack, { names: ['redis', null, 'postgres'] }));
    expect(plain).toMatch(brandTitle);
    expect(plain).not.toContain('tooltip-trigger');

    const titled = renderToStaticMarkup(createElement(LogoStack, { names: ['redis', null, 'postgres'], titles: ['cache', 'gone', 'orders-db'] }));
    expect(titled).not.toMatch(brandTitle);
    expect(titled.match(/tooltip-trigger/g)).toHaveLength(2);
});

test('the Machines list’s logos never show the brand’s title', () => {
    const html = renderToStaticMarkup(createElement(MachineLogoStack, { logos: [{ key: 'a', name: 'redis', title: 'cache' }] }));
    expect(html).not.toMatch(brandTitle);
    expect(html).toContain('tooltip-trigger');
});
