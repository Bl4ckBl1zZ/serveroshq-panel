/** tests/Feature/ThrottlePerRouteTest.php */
import { beforeEach, test } from 'vitest';
import { UserFactory } from '@tests/factories';
import { actingAs, testRoute } from '@tests/harness';

beforeEach(() => {
    testRoute('get', '/__throttle/poll', () => 'ok', { name: 'test.throttle.poll', middleware: ['web', 'throttle:60,1'] });
    testRoute('post', '/__throttle/make', () => 'ok', { name: 'test.throttle.make', middleware: ['web', 'throttle:3,1'] });
});

test('polling one throttled route leaves another route’s allowance alone', async () => {
    const user = await UserFactory.new().create();

    for (let i = 1; i <= 20; i++) {
        (await actingAs(user).get('/__throttle/poll')).assertOk();
    }

    (await actingAs(user).post('/__throttle/make')).assertOk();
});

test('each route still keeps to its own limit, per person', async () => {
    const user = await UserFactory.new().create();

    for (let i = 1; i <= 3; i++) {
        (await actingAs(user).post('/__throttle/make')).assertOk();
    }
    (await actingAs(user).post('/__throttle/make')).assertTooManyRequests();

    (await actingAs(await UserFactory.new().create()).post('/__throttle/make')).assertOk();
});
