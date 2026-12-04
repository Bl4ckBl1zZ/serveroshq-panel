/**
 * The Sleep facade (Illuminate\Support\Sleep), bound as `sleep`: Http retries and Proxmox's task
 * wait sleep through it, so Sleep.fake() records them instead of waiting.
 */
import { expect, it } from 'vitest';
import { Http } from '@/server/httpClient';
import { Sleep } from '@/server/laravel/sleep';

it('really waits when not faked', async () => {
    const started = Date.now();
    await Sleep.for(60).milliseconds();
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
});

it('records sleeps once faked, Http retries included', async () => {
    Sleep.fake();
    await Sleep.for(1).second();
    await Sleep.usleep(250_000);
    Sleep.assertSequence([1000, 250]);
    Http.fake({ '*': Http.sequence().push('no', 500).push('no', 500).push('ok', 200) });
    const response = await Http.retry(3, 100).get('https://example.test/flaky');
    expect(response.body()).toBe('ok');
    Sleep.assertSleptTimes(4);
    expect(() => Sleep.assertNeverSlept()).toThrow('Expected [0] sleeps but found [4].');
});
