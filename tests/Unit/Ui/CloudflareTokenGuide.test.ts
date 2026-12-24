import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test } from 'vitest';
import { CloudflareProvider } from '@/server/support/Integrations/Cloudflare/CloudflareProvider';
import CloudflareTokenGuide, { cloudflareGuide } from '@/ui/components/integrations/CloudflareTokenGuide';
import { setActiveLanguage } from '@/ui/lib/i18n';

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
    expect(hint).toContain('Under Policies, set the scope');
    expect(hint).toContain('only the zones ServerOS may change');
    expect(hint.includes('all accounts')).toBe(extra);
    expect(hint.includes('set the scope to the account, and to only the zones')).toBe(extra);
    expect(hint.includes('by hand')).toBe(extra);
    expect(hint).toMatch(/Then create the token\. Or copy a prompt for your own AI agent\.$/);
    expect(hint).not.toContain('  ');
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

afterEach(() => setActiveLanguage('en', {}));

test.each([
    ['en', ['filled in', 'Add them by hand', 'all accounts and all zones', 'Under Policies', 'create the token']],
    ['de', ['ausgefüllten', 'von Hand', 'alle Konten und alle Zonen', 'Policies', 'Erstellen Sie dann das Token']],
    ['zh-CN', ['Cloudflare 会打开并已填好权限。', '手动', '所有账户和所有区域', '创建令牌']],
])('the hint says to add the by-hand permissions before the account and zones, and to create the token last: %s', (locale, phrases) => {
    // The link has no account permission for load balancers, so the account scope only shows up in Cloudflare
    // once the person has added it by hand: the by-hand line has to come before the line about the scope.
    if (locale !== 'en') setActiveLanguage(locale, JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../lang', locale + '.json'), 'utf8')) as Record<string, string>);
    const { hint } = cloudflareGuide(true);
    const at = phrases.map((phrase) => hint.indexOf(phrase));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // A Chinese sentence ends in a full-width 。 that already leaves room: no space goes after it.
    expect(hint).not.toMatch(/ {2}|。 /);
});

test('the whole hint is announced, with the by-hand permissions in it and not on their own line', () => {
    const html = renderToStaticMarkup(createElement(CloudflareTokenGuide, { link: 'https://dash.cloudflare.com/profile/api-tokens', linkLabel: null }));
    expect(html).toContain('<p aria-live="polite" class="text-[12px]/4 text-fg-muted">' + cloudflareGuide(false).hint + '</p>');
    expect(html.match(/aria-live/g)).toHaveLength(1);
});
