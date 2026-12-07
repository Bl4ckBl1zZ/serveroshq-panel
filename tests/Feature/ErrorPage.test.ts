/** tests/Feature/ErrorPageTest.php */
import { test } from 'vitest';
import { response } from '@/server/http/responses';
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import { extensions } from '@/server/support/Extensions/Extensions';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get, getJson } from '@tests/harness';

test('unknown pages get our 404, with the right way back', async () => {
    (await get('/no-such-page'))
        .assertNotFound()
        .assertInertia((page) => page.component('errors/Error').where('status', 404).where('home.label', 'Go to the homepage'));

    const workspace = await WorkspaceFactory.new().create();
    (await actingAs((await workspace.related<User>('owner'))!).get(`${workspace.url()}/no-such-page`))
        .assertNotFound()
        .assertInertia((page) => page.where('home.label', 'Back to dashboard'));

    (await getJson('/no-such-page')).assertNotFound().assertJsonStructure(['message']);
});

test('the error page and suspended accounts name this install’s support address', async () => {
    config({ 'mail.support.address': 'help@example.com' });

    (await get('/no-such-page')).assertInertia((page) => page.where('support', 'help@example.com'));

    const workspace = await WorkspaceFactory.new().create();
    const owner = (await workspace.related<User>('owner'))!;
    await owner.forceFill({ suspended_at: now() }).save();
    (await actingAs(owner).get('/dashboard')).assertSessionHas('status', 'This account has been suspended. If you think that’s a mistake, email help@example.com.');
});

test('an error page an extension rendered is left as it is', async () => {
    extensions().addExceptionRenderer((_e, req) => (req.is('made-by-an-extension') ? response('The extension’s own page.', 404) : null));

    (await get('/made-by-an-extension')).assertNotFound().assertSee('The extension’s own page.');
    (await get('/not-the-extensions')).assertNotFound().assertDontSee('The extension’s own page.');
});
