/** tests/Feature/Mcp/InstallMcpTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Factory, Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { InstallChecks, type PortState } from '@/server/mcp/Install/InstallChecks';
import { config, getJson, withServerVariables, type TestResponse } from '@tests/harness';

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a tool's JSON, read freely like PHP's arrays
type Plan = Record<string, any>;

beforeEach(() => {
    Http.fake({
        'api.github.com/repos/serveroshq/panel/releases/latest': Http.response({
            tag_name: 'v1.9.0',
            published_at: '2026-11-18T09:58:29Z',
            html_url: 'https://github.com/serveroshq/panel/releases/tag/v1.9.0',
            body: 'Faster deploys.',
        }),
    });
});

function installMcp(method: string, params: Row = {}, ip = '198.51.100.7'): Promise<TestResponse> {
    return withServerVariables({ REMOTE_ADDR: ip }).postJson('https://serveros.test/mcp', { jsonrpc: '2.0', id: 1, method, params });
}

async function installTool(name: string, args: Row = {}): Promise<Plan> {
    const response = (await installMcp('tools/call', { name, arguments: args })).assertOk();

    return JSON.parse(response.json('result.content.0.text') as string) as Plan;
}

function fakeInstallNetwork(
    dns: Record<string, string[]> = {},
    ports: Record<number, PortState> = {},
    up: { status: number | null; error: string | null } = { status: 200, error: null },
): void {
    app.instance(
        InstallChecks.KEY,
        new InstallChecks(
            (host) => dns[host] ?? (host.startsWith('serveros-check-') ? (dns[`*.${host.slice(host.indexOf('.') + 1)}`] ?? []) : []),
            (_address, port) => ports[port] ?? 'open',
            () => up,
        ),
    );
}

const goodReport = [
    'os=Linux',
    'arch=x86_64',
    'distro=ubuntu 24.04',
    'cpus=2',
    'memory_mb=3911',
    'disk_free_mb=71000',
    'docker=none',
    'root=yes',
    'sudo=yes',
    'systemd=yes',
    'dir=/opt/serveros',
    'installed=no',
    'port_80=free',
    'port_443=free',
    'port_8443=free',
    'public_ipv4=203.0.113.10',
    'public_ipv6=',
].join('\n');

test('it introduces itself with instructions, six tools and an install prompt', async () => {
    (await installMcp('initialize', { protocolVersion: '2025-06-18' }))
        .assertOk()
        .assertJsonPath('result.serverInfo.name', 'serveros')
        .assertJsonPath('result.protocolVersion', '2025-06-18')
        .assertJsonPath('result.capabilities.prompts.listChanged', false);

    const tools = ((await installMcp('tools/list')).json('result.tools') as Row[]).map((tool) => tool.name);
    expect(tools).toEqual(['plan_install', 'check_server', 'check_dns', 'check_ports', 'check_panel', 'get_release']);

    (await installMcp('prompts/get', { name: 'install', arguments: { where: 'root@203.0.113.10' } }))
        .assertJsonPath('result.messages.0.role', 'user')
        .assertJsonPath('result.messages.0.content.text', (text: string) => text.includes('root@203.0.113.10') && text.includes('plan_install'));
});

test('the plan asks where first, then what a server install needs', async () => {
    let plan = await installTool('plan_install');
    expect(plan.ready).toBe(false);
    expect(plan.questions.map((q: Row) => q.id)).toEqual(['target']);
    expect(plan.questions[0].options.map((o: Row) => o.value)).toEqual(['server', 'this_computer', 'local']);
    expect(plan.release.version).toBe('1.9.0');

    plan = await installTool('plan_install', { target: 'server' });
    expect(plan.questions.map((q: Row) => q.id)).toEqual(['ssh', 'domain', 'email', 'tunnel']);

    plan = await installTool('plan_install', { target: 'server', ssh: 'root@203.0.113.10', domain: 'https://Panel.Example.com/', email: 'me@example.com' });
    expect(plan.ready).toBe(true);
    expect(plan.answers.domain).toBe('panel.example.com');
    expect(plan.steps[0].run).toBe("ssh root@203.0.113.10 'curl -fsSL https://raw.githubusercontent.com/serveroshq/panel/main/docker/self-hosted/install.sh | bash -s -- --check'");
    expect(plan.steps[3].run).toBe(
        "ssh -t root@203.0.113.10 'curl -fsSL https://raw.githubusercontent.com/serveroshq/panel/main/docker/self-hosted/install.sh | sudo bash -s -- --domain=panel.example.com --email=me@example.com --version=1.9.0'",
    );
    expect(plan.steps[3].confirm_first).toContain('only after they say yes');
    expect(plan.steps.filter((s: Row) => 'tool' in s).map((s: Row) => s.tool)).toEqual(['check_dns', 'check_ports', 'check_panel']);
    expect(plan.afterwards.upgrade).toBe("ssh root@203.0.113.10 'sudo serveros-panel upgrade'");
});

test('a second release on one day has a fourth number, as the latest or the version asked for', async () => {
    Http.swap(new Factory());
    Http.fake({ 'api.github.com/repos/serveroshq/panel/releases/latest': Http.response({ tag_name: 'v2026.12.15.1' }) });

    let plan = await installTool('plan_install', { target: 'local' });
    expect(plan.release.version).toBe('2026.12.15.1');
    expect(plan.steps[1].run).toContain('--version=2026.12.15.1');

    plan = await installTool('plan_install', { target: 'local', version: 'v2026.12.14.2' });
    expect(plan.steps[1].run).toContain('--version=2026.12.14.2');

    // The version asked for is kept while the questions are answered.
    plan = await installTool('plan_install', { version: 'v2026.12.14.2' });
    plan = await installTool('plan_install', { ...plan.answers, target: 'local' });
    expect(plan.steps[1].run).toContain('--version=2026.12.14.2');
});

test('a local install needs no questions past where', async () => {
    const plan = await installTool('plan_install', { target: 'local' });

    expect(plan.ready).toBe(true);
    expect(plan.answers.domain).toBe('serveros.localhost');
    expect(plan.steps[1].run).toBe('curl -fsSL https://raw.githubusercontent.com/serveroshq/panel/main/docker/self-hosted/install.sh | bash -s -- --local --version=1.9.0');
    expect(plan.steps[2].tell_the_person).toContain('https://serveros.localhost');
});

test('behind a tunnel it asks for the gateway name and keeps the token out of the chat', async () => {
    let plan = await installTool('plan_install', { target: 'this_computer', domain: 'panel.example.com', tunnel: true });
    expect(plan.questions.map((q: Row) => q.id)).toEqual(['gateway_host']);

    plan = await installTool('plan_install', { target: 'this_computer', domain: 'panel.example.com', tunnel: true, gateway_host: 'gateway.example.com' });
    expect(plan.ready).toBe(true);
    expect(plan.steps[3].run).toContain('--tunnel-token="$CLOUDFLARE_TUNNEL_TOKEN"');
    expect(plan.notes[0]).toContain('never paste it into the chat');
});

test('answers that could smuggle in commands are turned away', async () => {
    const plan = await installTool('plan_install', { target: 'server', ssh: 'root@host; rm -rf /', domain: 'panel.example.com$(id)', email: 'a@b.co`id`' });

    expect(plan.ready).toBe(false);
    expect(plan.questions.map((q: Row) => q.id)).toEqual(['ssh', 'domain', 'email', 'tunnel']);
    expect(plan.problems).toHaveLength(3);
});

test('it reads the server check and says what to fix', async () => {
    const ok = await installTool('check_server', { report: goodReport });
    expect(ok.status).toBe('ok');
    expect(ok.can_install).toBe(true);
    expect(ok.server_ip).toBe('203.0.113.10');

    const busy = await installTool('check_server', { report: goodReport.replace('port_443=free', 'port_443=busy:nginx').replace('sudo=yes', 'sudo=no').replace('root=yes', 'root=no') });
    expect(busy.status).toBe('fail');
    expect(busy.needs_person).toBe(true);
    expect(busy.lines.map((l: Row) => l.text).join(' ')).toContain('Port 443 is in use (nginx)');

    const mac = 'os=Darwin\narch=arm64\ncpus=8\nmemory_mb=16384\ndisk_free_mb=30000\ndocker=29.3.1\ncompose=5.1.1\nroot=no\nsudo=no\ninstalled=no\nport_80=free\nport_443=free\nport_8443=free';
    expect((await installTool('check_server', { report: mac })).status).toBe('fail');
    expect((await installTool('check_server', { report: mac, local: true })).status).toBe('ok');

    expect((await installTool('check_server', { report: 'hello' })).can_install).toBe(false);
});

test('it checks DNS, the wildcard and Cloudflare’s proxy', async () => {
    fakeInstallNetwork({ 'panel.example.com': ['203.0.113.10'], '*.panel.example.com': ['203.0.113.10'] });
    expect((await installTool('check_dns', { domain: 'panel.example.com', server_ip: '203.0.113.10' })).status).toBe('ok');

    fakeInstallNetwork({ 'panel.example.com': ['203.0.113.10'] });
    const missing = await installTool('check_dns', { domain: 'panel.example.com', server_ip: '203.0.113.10' });
    expect(missing.status).toBe('fail');
    expect(missing.records[1]).toEqual({ type: 'A', name: '*.panel.example.com', value: '203.0.113.10', proxy: 'DNS only (grey cloud on Cloudflare)' });

    fakeInstallNetwork({ 'panel.example.com': ['104.16.1.1'], '*.panel.example.com': ['104.16.1.1'] });
    const proxied = await installTool('check_dns', { domain: 'panel.example.com', server_ip: '203.0.113.10' });
    expect(proxied.status).toBe('fail');
    expect(proxied.lines[0].text).toContain('Cloudflare’s proxy');
});

test('it checks ports from the internet, only on public addresses', async () => {
    fakeInstallNetwork({}, { 80: 'closed', 443: 'closed', 8443: 'blocked' });
    const ports = await installTool('check_ports', { host: '203.0.113.10' });
    expect(ports.status).toBe('fail');
    expect(ports.ports).toEqual({ '80': 'closed', '443': 'closed', '8443': 'blocked' });

    fakeInstallNetwork({ 'intranet.example.com': ['10.0.0.5'] });
    expect((await installTool('check_ports', { host: '127.0.0.1' })).address).toBeNull();
    expect((await installTool('check_ports', { host: '169.254.169.254' })).address).toBeNull();
    expect((await installTool('check_ports', { host: 'intranet.example.com' })).address).toBeNull();
});

test('it checks the finished panel', async () => {
    fakeInstallNetwork({ 'panel.example.com': ['203.0.113.10'] });
    expect((await installTool('check_panel', { domain: 'panel.example.com' })).status).toBe('ok');

    fakeInstallNetwork({ 'panel.example.com': ['203.0.113.10'] }, { 8443: 'blocked' }, { status: null, error: 'cURL error 60: SSL certificate problem' });
    const panel = await installTool('check_panel', { domain: 'panel.example.com' });
    expect(panel.status).toBe('fail');
    expect(panel.lines[0].status).toBe('warn');
    expect(panel.lines[1].status).toBe('fail');
});

test('network checks are limited per address', async () => {
    fakeInstallNetwork({ 'panel.example.com': ['203.0.113.10'] });
    for (let i = 1; i <= 20; i++) {
        await installMcp('tools/call', { name: 'check_panel', arguments: { domain: 'panel.example.com' } }, '198.51.100.9');
    }

    (await installMcp('tools/call', { name: 'check_panel', arguments: { domain: 'panel.example.com' } }, '198.51.100.9')).assertJsonPath('result.isError', true);
    (await installMcp('tools/call', { name: 'plan_install', arguments: {} }, '198.51.100.9')).assertJsonPath('result.isError', false);
});

test('it isn’t there on self-hosted panels, and answers POST only', async () => {
    config({ 'serveros.edition': 'self-hosted' });
    expect([404, 503]).toContain((await installMcp('initialize')).status);

    config({ 'serveros.edition': 'cloud' });
    (await getJson('https://serveros.test/mcp')).assertStatus(405);
});
