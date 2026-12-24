import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import ServiceSecrets from '@/ui/components/service/ServiceSecrets';

const render = (newer: string[], gone: string[], canManage = true) =>
    renderToStaticMarkup(createElement(ServiceSecrets, { secrets: { newer, gone, account: 'bao.example.com' }, canManage, canRedeploy: true, redeploying: false, onRedeploy: () => {} }));

test('a changed secret is named with Deploy again, for people who can manage machines', () => {
    const html = render(['secret/shop'], []);
    expect(html).toContain('A secret this app uses changed in OpenBao (secret/shop). Deploy it again to pick it up.');
    expect(html).toContain('bao.example.com');
    expect(html).toMatch(/<button(?![^>]* disabled="")[^>]*>.*Deploy again/);
    expect(render(['secret/shop'], [], false)).not.toContain('Deploy again');
});

test('Deploy again is off while a secret can’t be read', () => {
    const html = render(['secret/shop'], ['secret/mail']);
    expect(html).toContain('A secret this app uses can’t be read in OpenBao (secret/mail). Deploying it again fails until there’s a version to read.');
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>.*Deploy again/);
    expect(render([], ['secret/mail'])).not.toContain('Deploy again');
});
