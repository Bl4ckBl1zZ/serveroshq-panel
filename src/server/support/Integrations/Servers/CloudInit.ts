/**
 * App\Support\Integrations\Servers\CloudInit: the cloud-init a server made from ServerOS
 * starts with: Docker, then the panel's install command, so the machine joins on its own, then
 * the lines of a package's setup profile (SetupProfile), if one was picked.
 */
export class CloudInit {
    static userData(hostname: string, install: string, setup: string | null = null): string {
        // The script holds the machine's join token, so it deletes itself however the install ends,
        // not only when every step worked.
        const script = [
            '#!/bin/bash',
            "trap 'rm -f /root/serveros-install.sh' EXIT",
            'set -e',
            'curl -fsSL https://get.docker.com | sh',
            install,
            ...CloudInit.lines(setup),
        ]
            .map((line) => '      ' + line)
            .join('\n');

        return [
            '#cloud-config',
            `hostname: ${hostname}`,
            'write_files:',
            '  - path: /root/serveros-install.sh',
            "    permissions: '0700'",
            '    content: |',
            script,
            'runcmd:',
            '  - [ bash, /root/serveros-install.sh ]',
        ].join('\n');
    }

    /** The same install as a script to run in a server that's already up (through a guest agent). */
    static script(install: string, setup: string | null = null): string {
        return (
            [
                '#!/bin/bash',
                'set -e',
                'cloud-init status --wait >/dev/null 2>&1 || true',
                'command -v docker >/dev/null 2>&1 || curl -fsSL https://get.docker.com | sh',
                install,
                ...CloudInit.lines(setup),
            ].join('\n') + '\n'
        );
    }

    private static lines(setup: string | null): string[] {
        return setup === null || setup === '' ? [] : setup.split('\n');
    }

    /** The same install as one line to paste into a root shell. */
    static oneLine(install: string): string {
        return '(command -v docker >/dev/null 2>&1 || curl -fsSL https://get.docker.com | sh) && ' + install;
    }

    /** Adds SSH public keys to the default user, for providers that take only one key when the server is made. */
    static withKeys(userData: string, publicKeys: string[]): string {
        const keys = publicKeys.map((key) => key.replace(/\s+/g, ' ').trim()).filter((key) => /^[a-z0-9@.-]+ [A-Za-z0-9+/=]+( .*)?$/.test(key));
        if (keys.length === 0 || !userData.startsWith('#cloud-config\n')) return userData;
        const lines = keys.map((key) => '  - ' + JSON.stringify(key));

        return '#cloud-config\nssh_authorized_keys:\n' + lines.join('\n') + '\n' + userData.slice('#cloud-config\n'.length);
    }

    static hostname(name: string): string {
        const slug = name
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+|-+$/g, '');

        return (slug === '' ? 'server' : slug).slice(0, 63);
    }
}
