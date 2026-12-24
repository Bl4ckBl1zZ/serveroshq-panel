/** tests/js/resource-apps.test.mjs */
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'vitest';
import ResourceApps from '@/ui/components/projects/ResourceApps';
import type { NodeLink } from '@/ui/components/projects/types';

function render(...names: (string | null)[]): string {
    const links = names.map((name, id) => ({
        other: name ? { id, name, image: 'node:22', icon: '/' + id + '.png' } : undefined,
    })) as NodeLink[];

    return renderToStaticMarkup(createElement(ResourceApps, { name: 'data', links }));
}

test('the resource cell shows one app by name and a count for several apps', () => {
    assert.match(render(), /–/);
    const one = render('storefront', null);
    assert.match(one, /storefront/);
    assert.doesNotMatch(one, /<button/);
    const two = render('storefront', 'worker');
    assert.match(two, /Used by 2 apps/);
    const many = render('storefront', 'worker', 'reports', 'admin');
    assert.match(many, /aria-haspopup="dialog"/);
    assert.match(many, /Used by 4 apps/);
    assert.doesNotMatch(many, /storefront|worker|reports|admin/);
    assert.equal(many.match(/<img /g)?.length, 3);
});
