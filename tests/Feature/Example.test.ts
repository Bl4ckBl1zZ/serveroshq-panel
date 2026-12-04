/** tests/Feature/ExampleTest.php (a PHPUnit class). */
import { test } from 'vitest';
import { followingRedirects, route } from '@tests/harness';

test('Returns a successful response', async () => {
    const response = await followingRedirects().get(route('home'));

    response.assertOk();
});
