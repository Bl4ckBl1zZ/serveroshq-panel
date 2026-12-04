/** tests/Feature/TeamPushTest.php */
import { test } from 'vitest';
import { Http } from '@/server/httpClient';
import { SendNtfy } from '@/server/jobs/SendNtfy';
import { Queue } from '@/server/queue';
import { TeamPush } from '@/server/support/TeamPush';
import { config, post, route } from '@tests/harness';

test('a push goes to the ntfy topic as JSON, with the token when there is one', async () => {
    config({ 'services.ntfy.server': 'https://ntfy.example.com/', 'services.ntfy.topic': 'serveros-team', 'services.ntfy.token': 'tk_secret' });
    Http.fake({ 'ntfy.example.com': Http.response({ id: 'abc' }) });

    await new SendNtfy('Payment received', '£12.00 for a plan', 'https://serveros.test/admin/workspaces/1', 'moneybag').handle();

    Http.assertSent(
        (request) =>
            request.url() === 'https://ntfy.example.com' &&
            request.hasHeader('Authorization', 'Bearer tk_secret') &&
            JSON.stringify(request.data()) ===
                JSON.stringify({
                    topic: 'serveros-team',
                    title: 'Payment received',
                    message: '£12.00 for a plan',
                    click: 'https://serveros.test/admin/workspaces/1',
                    tags: ['moneybag'],
                }),
    );
});

test('nothing is pushed until a topic is set', async () => {
    Queue.fake([SendNtfy]);

    config({ 'services.ntfy.topic': null });
    await TeamPush.send('New signup', 'Sam (sam@example.com)');
    Queue.assertNothingPushed();

    config({ 'services.ntfy.topic': 'serveros-team' });
    await TeamPush.send('New signup', 'Sam (sam@example.com)');
    Queue.assertPushed(SendNtfy, 1);
});

test('a new signup is pushed to the team', async () => {
    config({ 'services.ntfy.topic': 'serveros-team' });
    Queue.fake([SendNtfy]);

    await post(route('register.store'), {
        name: 'Test User',
        email: 'test@example.com',
        password: 'password',
        password_confirmation: 'password',
    });

    Queue.assertPushed(SendNtfy, (push: SendNtfy) => push.title === 'New signup' && push.message === 'A new user signed up');
});
