/** tests/Feature/CloudInitTest.php */
import yaml from 'js-yaml';
import { expect, test } from 'vitest';
import { CloudInit } from '@/server/support/Integrations/Servers/CloudInit';

test('a new server’s install script deletes itself however the install ends, since it holds the join token', () => {
    const data = CloudInit.userData('web-1', 'curl -fsSL https://serveros.test/install.sh | bash -s -- --token=SECRET');

    expect(data).toContain("trap 'rm -f /root/serveros-install.sh' EXIT");
    expect(data.indexOf('trap ')).toBeLessThan(data.indexOf('set -e'));
    expect(data.indexOf('set -e')).toBeLessThan(data.indexOf('--token=SECRET'));
});

test('a setup block runs after the ServerOS install, in the first start and in a server that’s already up', () => {
    const setup = "echo one\ncat <<'END'\n  indented: yes\n\nEND";
    const data = yaml.load(CloudInit.userData('web-1', 'install-serveros', setup)) as { write_files: { content: string }[] };
    const lines = data.write_files[0].content.trimEnd().split('\n');

    expect(lines.slice(-6)).toEqual(['install-serveros', ...setup.split('\n')]);
    expect(CloudInit.script('install-serveros', setup).endsWith(`\ninstall-serveros\n${setup}\n`)).toBe(true);
    expect(CloudInit.userData('web-1', 'install-serveros', '')).toBe(CloudInit.userData('web-1', 'install-serveros'));
    expect(CloudInit.script('install-serveros').endsWith('\ninstall-serveros\n')).toBe(true);
});
