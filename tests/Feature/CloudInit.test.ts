/** tests/Feature/CloudInitTest.php */
import { expect, test } from 'vitest';
import { CloudInit } from '@/server/support/Integrations/Servers/CloudInit';

test('a new server’s install script deletes itself however the install ends, since it holds the join token', () => {
    const data = CloudInit.userData('web-1', 'curl -fsSL https://serveros.test/install.sh | bash -s -- --token=SECRET');

    expect(data).toContain("trap 'rm -f /root/serveros-install.sh' EXIT");
    expect(data.indexOf('trap ')).toBeLessThan(data.indexOf('set -e'));
    expect(data.indexOf('set -e')).toBeLessThan(data.indexOf('--token=SECRET'));
});
