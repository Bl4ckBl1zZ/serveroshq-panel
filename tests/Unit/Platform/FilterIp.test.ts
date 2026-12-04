/** PHP filter_var IP flags and Symfony IpUtils, against the oracle (port/oracle/probes/platform_filter_ip.php). */
import { expect, test } from 'vitest';
import fixture from '@tests/fixtures/platform/filter_ip.json';
import { checkIp, filterIp, PRIVATE_SUBNETS } from '@/server/laravel/ip';

test('filter_var and IpUtils::checkIp answer like PHP', () => {
    const ours: Record<string, Record<string, boolean>> = {};
    for (const ip of Object.keys(fixture)) {
        ours[ip] = {
            ip: filterIp(ip),
            v4: filterIp(ip, { v4: true }),
            v6: filterIp(ip, { v6: true }),
            nopriv: filterIp(ip, { noPriv: true }),
            nores: filterIp(ip, { noRes: true }),
            v4nopriv: filterIp(ip, { v4: true, noPriv: true, noRes: true }),
            v6nopriv: filterIp(ip, { v6: true, noPriv: true, noRes: true }),
            blocked: checkIp(ip, PRIVATE_SUBNETS),
        };
    }
    expect(ours).toEqual(fixture);
});
