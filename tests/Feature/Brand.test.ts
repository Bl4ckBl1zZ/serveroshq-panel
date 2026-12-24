/** tests/Feature/BrandTest.php */
import { expect, test } from 'vitest';
import { config, get, route, type AssertableInertia } from '@tests/harness';
import { now } from '@/server/laravel/clock';
import { User } from '@/server/models/User';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';

function brandFooter(): string {
    return String(new MonitorAlert('api is down', ['It stopped answering.'], 'https://example.com/monitors/1', true).toMail(new User({ name: 'Sam Carter', email: 'sam@acme.dev' })).render());
}

function unbranded(): void {
    config({
        'serveros.brand': { company: null, address: null, website: null, terms_url: null, privacy_url: null, agent_email: null, source_url: 'https://github.com/serveroshq/panel', discord_url: null },
        'app.name': 'ServerOS',
        'app.url': 'https://panel.example.com',
        'app.domain': 'panel.example.com',
        'serveros.mail_links': null,
        'serveros.mail_socials': null,
    });
}

test('an install that names nobody shows no company or terms, and signs its emails with its own name and address', async () => {
    unbranded();

    (await get(route('login'))).assertInertia((page: AssertableInertia) => page.where('brand', { company: null, terms: null, privacy: null, source: 'https://github.com/serveroshq/panel', discord: null }));

    const footer = brandFooter();
    expect(footer).toContain('<a href="https://panel.example.com" style="color:#8A8A84; text-decoration:underline;">panel.example.com</a>');
    expect(footer).toContain('&copy; ' + now().year + ' ServerOS</p>');
    expect(footer).not.toContain('ServerOS Cloud Ltd');
    expect(footer).not.toContain('serveros.com');

    expect(AgentSpec.script()).toContain('user.email="${SERVEROS_AGENT_AUTHOR_EMAIL:-agent@panel.example.com}"');
    expect(AgentSpec.script()).not.toContain('agent@serveros.com');
});

test('a company, its address and its terms show where serveros.com’s always did', async () => {
    unbranded();
    config({
        'serveros.brand': {
            company: 'Example Hosting Ltd',
            address: '1 Example Street, London',
            website: 'example.com',
            terms_url: '/terms',
            privacy_url: 'https://example.com/privacy',
            agent_email: 'bot@example.com',
            source_url: null,
        },
    });

    (await get(route('login'))).assertInertia((page: AssertableInertia) => page.where('brand', { company: 'Example Hosting Ltd', terms: '/terms', privacy: 'https://example.com/privacy', source: null, discord: null }));

    const footer = brandFooter();
    expect(footer).toContain('<a href="https://panel.example.com" style="color:#8A8A84; text-decoration:underline;">example.com</a>');
    expect(footer).toContain('&copy; ' + now().year + ' Example Hosting Ltd · 1 Example Street, London');

    expect(AgentSpec.script()).toContain('${SERVEROS_AGENT_AUTHOR_EMAIL:-bot@example.com}');
});

test('an agent email that could break out of the script is never used', () => {
    unbranded();
    config({ 'serveros.brand.agent_email': 'x"; rm -rf / #@example.com' });

    expect(AgentSpec.script()).toContain('${SERVEROS_AGENT_AUTHOR_EMAIL:-agent@localhost}');
});
