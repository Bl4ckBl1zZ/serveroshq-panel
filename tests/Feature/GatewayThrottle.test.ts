/** tests/Feature/GatewayThrottleTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { config, postJson } from '@tests/harness';

test('one busy machine does not use up the gateway limit for every other machine', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const busy = crypto.randomUUID();
    const quiet = crypto.randomUUID();
    const ingest = (uid: string) => postJson('/api/gateway/machines/' + uid + '/ingest', { envelopes: [] }, { 'X-Gateway-Secret': 'test-gateway-secret' });

    for (let i = 0; i < 600; i++) {
        expect((await ingest(busy)).status).not.toBe(429);
    }

    (await ingest(busy)).assertStatus(429);
    expect((await ingest(quiet)).status).not.toBe(429);
    expect((await postJson('/api/gateway/machines/' + quiet + '/closed', {}, { 'X-Gateway-Secret': 'test-gateway-secret' })).status).not.toBe(429);
});
