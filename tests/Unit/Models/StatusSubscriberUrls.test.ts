import { expect, it } from 'vitest';
import { StatusPage } from '@/server/models/StatusPage';
import { StatusSubscriber } from '@/server/models/StatusSubscriber';

it('builds the confirm and unsubscribe links from the page slug and token', async () => {
    const subscriber = new StatusSubscriber({ token: 'tok123' });
    subscriber.setRelation('subscribable', new StatusPage({ slug: 'web-one' }));
    expect(await subscriber.confirmUrl()).toBe('https://serveros.test/status/web-one/subscribe/tok123');
    expect(await subscriber.unsubscribeUrl()).toMatch(/^https:\/\/serveros\.test\/status\/web-one\/.*tok123/);
});
