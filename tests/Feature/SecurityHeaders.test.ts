/** tests/Feature/SecurityHeadersTest.php. */
import { it } from 'vitest';
import { response } from '@/server/http/responses';
import type { User } from '@/server/models/User';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get, testRoute } from '@tests/harness';

it('keeps panel pages from being framed by other sites', async () => {
    const workspace = await WorkspaceFactory.new().create();

    const res = (await actingAs((await workspace.related<User>('owner'))!).get(`${workspace.url()}/machines`)).assertOk();

    res.assertHeader('Content-Security-Policy', "frame-ancestors 'self'")
        .assertHeader('X-Frame-Options', 'SAMEORIGIN')
        .assertHeader('X-Content-Type-Options', 'nosniff')
        .assertHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
});

it('sends HSTS only over https on an https panel', async () => {
    config({ 'app.url': 'https://serveros.test' });
    (await get('https://serveros.test/login')).assertOk().assertHeader('Strict-Transport-Security', 'max-age=31536000');
    (await get('http://serveros.test/login')).assertHeaderMissing('Strict-Transport-Security');

    config({ 'app.url': 'http://panel.local' });
    (await get('https://panel.local/login')).assertHeaderMissing('Strict-Transport-Security');
});

it('leaves a page that sets its own framing rules alone', async () => {
    testRoute('get', '/_embeddable', () => response('ok').header('Content-Security-Policy', 'frame-ancestors *'), { middleware: ['web'] });
    testRoute('get', '/_frameless', () => response('ok').withHeaders({ 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }), { middleware: ['web'] });

    (await get('/_embeddable')).assertHeader('Content-Security-Policy', 'frame-ancestors *').assertHeaderMissing('X-Frame-Options');
    (await get('/_frameless')).assertHeader('X-Frame-Options', 'DENY').assertHeader('Referrer-Policy', 'no-referrer');
});
