/** Discord's account page panel: its channel pickers, linked people, commands and posts. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import ChatAccount from '@/ui/components/integrations/ChatAccount';
import { isChatAccount } from '@/ui/components/integrations/chat';
import type { DiscordAccount } from '@/ui/components/integrations/chat';

vi.mock('@/ui/lib/inertia', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/ui/lib/inertia')>();
    const page = { component: 'workspace/IntegrationShow', url: '/acme/integrations/3', props: { workspace: { slug: 'acme' }, errors: {} } };

    return { ...original, usePage: () => page, currentPage: () => page };
});

const account: DiscordAccount = {
    kind: 'discord',
    channels: [{ id: '1', name: 'alerts' }],
    error: null,
    alerts: '1',
    deploys: null,
    commands: true,
    members: [{ id: 1, name: 'Dana', discord: 'dana', linkedAt: null }],
    posts: [{ id: 1, subject: 'Shop is down', state: 'open', error: null, at: null }],
};
const render = (change: Partial<DiscordAccount> = {}): string => renderToStaticMarkup(createElement(ChatAccount, { account: { ...account, ...change }, integrationId: 3 }));

test('Discord’s account shows its channels, people, commands and recent posts', () => {
    expect(isChatAccount(account)).toBe(true);
    const html = render();
    for (const text of ['#alerts', 'Each finished deploy. Failed deploys go here instead of to alerts.', 'Look for channels again', 'Dana', '@dana', '/checknow homepage', 'Only the person who types it sees the answer', 'Shop is down']) {
        expect(html).toContain(text);
    }
});

test('Discord’s account says when the channels can’t be read or the commands aren’t registered', () => {
    const html = render({ error: 'Discord couldn’t be reached.', commands: false, members: [] });
    expect(html).toContain('Discord couldn’t be reached.');
    expect(html).toContain('Check again to register them.');
    expect(html).toContain('Nobody linked yet');
});
