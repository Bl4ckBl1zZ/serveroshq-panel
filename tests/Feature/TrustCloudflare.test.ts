/** tests/Feature/TrustCloudflareTest.php */
import { beforeEach, test } from 'vitest';
import { testRoute, withServerVariables } from '@tests/harness';

beforeEach(() => {
    testRoute('get', '/__ip', (req) => req.ip() ?? '');
});

test('through Cloudflare, the visitor address is the client IP', async () => {
    (await withServerVariables({ REMOTE_ADDR: '162.158.33.152' }).withHeaders({ 'CF-Connecting-IP': '203.0.113.9' }).get('/__ip')).assertSee('203.0.113.9');
});

test('from anywhere else, the header is ignored', async () => {
    (await withServerVariables({ REMOTE_ADDR: '198.51.100.7' }).withHeaders({ 'CF-Connecting-IP': '203.0.113.9' }).get('/__ip')).assertSee('198.51.100.7');

    (await withServerVariables({ REMOTE_ADDR: '162.158.33.152' }).withHeaders({ 'CF-Connecting-IP': 'not-an-ip' }).get('/__ip')).assertSee('162.158.33.152');
});
