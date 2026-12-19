import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { CloudflareProvider } from '@/server/support/Integrations/Cloudflare/CloudflareProvider';
import CloudflareTokenGuide, { cloudflareGuide } from '@/ui/components/integrations/CloudflareTokenGuide';

test('the Cloudflare form prefills just the base permissions and keeps the manual link', () => {
    const [field] = new CloudflareProvider().fields();
    expect(field).toMatchObject({ key: 'token', secret: true, link: 'https://dash.cloudflare.com/profile/api-tokens', help: null });
    const html = renderToStaticMarkup(createElement(CloudflareTokenGuide, { link: field!.link!, linkLabel: field!.linkLabel }));
    const url = new URL(html.match(/href="([^"]+)"/)![1]!.replaceAll('&amp;', '&'));
    expect(url.origin + url.pathname).toBe(field!.link);
    expect(Object.fromEntries(url.searchParams)).toEqual({
        permissionGroupKeys: JSON.stringify([{ key: 'zone', type: 'read' }, { key: 'dns', type: 'edit' }, { key: 'cache', type: 'purge' }]),
        accountId: '*',
        zoneId: 'all',
        name: 'ServerOS',
    });
    expect(html).toContain('href="' + field!.link + '"');
    expect(html).toContain('Copy prompt');
    expect(html).not.toContain('Workers');
});

test.each([false, true])('the link hint, prompt and manual list agree with load balancers set to %s', (extra) => {
    const { hint, permissions, byHand, prompt } = cloudflareGuide(extra);
    expect(hint).toContain('all zones');
    expect(hint).toContain('Zone Resources');
    expect(hint.includes('all accounts')).toBe(extra);
    expect(hint.includes('Account Resources')).toBe(extra);
    expect(byHand).toEqual(extra ? ['Account › Load Balancing: Monitors and Pools › Edit', 'Zone › Load Balancers › Edit'] : []);
    expect(permissions).toEqual(['Zone › Zone › Read', 'Zone › DNS › Edit', 'Zone › Cache Purge › Purge', ...byHand]);
    expect(prompt.split('\n').filter((s) => s.startsWith('- '))).toEqual(permissions.map((s) => '- ' + s));
    expect(prompt.includes('which account')).toBe(extra);
    expect(prompt).toContain('user API token');
    expect(prompt).toContain('show me the plan and wait for my OK');
    expect(prompt).toContain('Show the token only to me');
    expect(prompt).toContain('Don’t ask me to paste an existing key or token');
    expect(prompt).not.toMatch(/https?:\/\/|[A-Za-z0-9_-]{32,}/);
});
