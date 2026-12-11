/**
 * Mirrors tests/Support/FakeVultr.php: a small stand-in for the Vultr API v2, so tests
 * never call the real one. It keeps instances and snapshots, records every call, and can
 * be told to fail the next calls to a path. Like Vultr, it has no actions: changes show
 * on the instance after a few reads.
 *
 *   const vultr = FakeVultr.install();
 *   const id = FakeVultr.id(1);
 *   vultr.instance(id, 'web-1', '203.0.113.10', '2001:db8:1::');
 *   await Http.withToken(FakeVultr.KEY).get(`https://api.vultr.com/v2/instances/${id}`);
 *   expect(vultr.called()).toEqual([`GET instances/${id}`]);
 *   expect(vultr.instances[id].power_status).toBe('running');
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { parseStr } from '@/server/httpClient/php';
import { intval, strval, trim } from '@/server/laravel/php';
import { type PhpArray, arrayCast, arraySlice, base64DecodeStrict, isEmptyArray, isPhpArray, phpDecoded } from './support/cloudFakeArrays';

export interface FakeVultrCall {
    method: string;
    path: string;
    body: PhpArray;
    query: PhpArray;
}

interface Failure {
    status: number;
    body: PhpArray;
    headers: Record<string, string>;
}

export class FakeVultr {
    static readonly KEY = 'VULTRTESTKEY0123456789ABCDEFGHIJKLMN';

    instances: Record<string, PhpArray> = {};

    loadBalancers: Record<string, PhpArray> = {};

    snapshots: Record<string, PhpArray> = {};

    calls: FakeVultrCall[] = [];

    /** Reads of an instance before a change shows on it. */
    settlePolls = 1;

    private pending: Record<string, { polls: number; apply: () => void }> = {};

    private failures: Record<string, Failure[]> = {};

    private next = 1;

    static install(strict = true): FakeVultr {
        const fake = new FakeVultr();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'api.vultr.com/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    static id(n: number): string {
        return 'cb676a46-66fd-4dfb-b839-' + padInt(n, 12);
    }

    instance(id: string, label: string, ipv4: string | null, v6Network: string | null = null, overrides: PhpArray = {}): this {
        const plan = FakeVultr.plan(strval(overrides.plan ?? 'vc2-1c-2gb'));
        this.instances[id] = {
            id,
            os: 'Ubuntu 24.04 LTS x64',
            ram: plan.ram,
            disk: plan.disk,
            plan: plan.id,
            main_ip: ipv4 ?? '0.0.0.0',
            vcpu_count: plan.vcpu_count,
            region: 'ams',
            date_created: '2026-11-01T10:00:00+00:00',
            status: 'active',
            allowed_bandwidth: 2000,
            netmask_v4: '255.255.254.0',
            gateway_v4: '203.0.113.1',
            power_status: 'running',
            server_status: 'ok',
            v6_network: v6Network ?? '',
            v6_main_ip: v6Network === null ? '' : v6Network + '1',
            v6_network_size: v6Network === null ? 0 : 64,
            label,
            internal_ip: '',
            kvm: '',
            hostname: label,
            os_id: 2284,
            app_id: 0,
            image_id: '',
            firewall_group_id: '',
            features: ['ipv6'],
            tags: [],
            user_scheme: 'root',
            ...overrides,
        };

        return this;
    }

    failNext(method: string, path: string, status: number, body: PhpArray = [], headers: Record<string, string> = {}): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body, headers });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => method === null || call.method === method).map((call) => call.method + ' ' + call.path);
    }

    bodyOf(method: string, path: string): PhpArray | null {
        for (const call of [...this.calls].reverse()) {
            if (call.method === method && call.path === path) {
                return call.body;
            }
        }

        return null;
    }

    handle(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = trim(url.path.substring('/v2'.length), '/');
        const query = phpDecoded(parseStr(url.query));
        const method = request.method().toUpperCase();
        const body: unknown = phpDecoded(request.data());
        this.calls.push({ method, path, body: isPhpArray(body) ? body : [], query });

        const key = method + ' ' + path;
        const failure = (this.failures[key] ?? []).shift();
        if (failure !== undefined) {
            return Http.response(isEmptyArray(failure.body) ? { error: 'Internal error', status: failure.status } : failure.body, failure.status, failure.headers);
        }
        if (request.header('Authorization')[0] !== 'Bearer ' + FakeVultr.KEY) {
            return Http.response({ error: 'Invalid API token.', status: 401 }, 401);
        }

        return this.route(method, path, isPhpArray(body) ? body : [], query);
    }

    private route(method: string, path: string, body: PhpArray, query: PhpArray): FakeResponse {
        const parts = path.split('/');
        const id = strval(parts[1] ?? '');
        const known = parts[0] === 'instances' && Object.hasOwn(this.instances, id);

        if (method === 'GET' && path === 'account') {
            return Http.response({
                account: {
                    name: 'Sam Rivera',
                    email: 'sam@example.com',
                    acls: ['manage_users', 'subscriptions', 'provisioning', 'billing'],
                    balance: -12.5,
                    pending_charges: 3.1,
                    last_payment_date: '2026-11-01T00:00:00+00:00',
                    last_payment_amount: -20,
                },
            });
        }
        if (method === 'GET' && path === 'instances') {
            return this.page(
                'instances',
                Object.keys(this.instances).map((i) => this.read(i)),
                query,
            );
        }
        if (method === 'POST' && path === 'instances') {
            return this.create(body);
        }
        if (parts[0] === 'instances' && parts.length >= 2 && !known) {
            return this.notFound();
        }
        if (method === 'GET' && parts[0] === 'instances' && parts.length === 2) {
            return Http.response({ instance: this.read(id) });
        }
        if (method === 'PATCH' && parts[0] === 'instances' && parts.length === 2) {
            return this.upgrade(id, body);
        }
        if (method === 'DELETE' && parts[0] === 'instances' && parts.length === 2) {
            return this.deleteInstance(id);
        }
        if (method === 'GET' && parts[0] === 'instances' && (parts[2] ?? null) === 'upgrades') {
            return Http.response({ upgrades: { plans: this.upgradesFor(id) } });
        }
        if (method === 'POST' && parts[0] === 'instances' && ['reboot', 'start', 'halt'].includes(parts[2] ?? '')) {
            return this.power(id, strval(parts[2]));
        }
        if (method === 'GET' && path === 'snapshots') {
            return this.page('snapshots', Object.values(this.snapshots), query);
        }
        if (method === 'POST' && path === 'snapshots') {
            return this.takeSnapshot(body);
        }
        if (method === 'DELETE' && parts[0] === 'snapshots') {
            return this.deleteSnapshot(id);
        }
        if (method === 'GET' && path === 'regions') {
            return this.page('regions', [FakeVultr.region('ams'), FakeVultr.region('fra'), FakeVultr.region('ewr')], query);
        }
        if (method === 'GET' && path === 'plans') {
            return this.page(
                'plans',
                ['vc2-1c-1gb', 'vc2-1c-2gb', 'vc2-2c-4gb', 'vc2-4c-8gb', 'voc-g-2c-8gb-50s', 'vcg-a100-1c-6g-4vram'].map((p) => FakeVultr.plan(p)),
                query,
            );
        }
        if (method === 'GET' && path === 'os') {
            return this.page(
                'os',
                [
                    { id: 1743, name: 'Ubuntu 22.04 LTS x64', arch: 'x64', family: 'ubuntu' },
                    { id: 2284, name: 'Ubuntu 24.04 LTS x64', arch: 'x64', family: 'ubuntu' },
                    { id: 2465, name: 'Ubuntu 25.04 x64', arch: 'x64', family: 'ubuntu' },
                    { id: 2136, name: 'Debian 12 x64 (bookworm)', arch: 'x64', family: 'debian' },
                    { id: 2076, name: 'Alpine Linux x64', arch: 'x64', family: 'alpinelinux' },
                    { id: 159, name: 'Custom', arch: 'x64', family: 'iso' },
                ],
                query,
            );
        }
        if (method === 'GET' && path === 'ssh-keys') {
            return this.page('ssh_keys', [{ id: '3b8066a7-b438-455a-9688-44afc9a3597f', date_created: '2026-01-01T00:00:00+00:00', name: 'sam@laptop', ssh_key: 'ssh-ed25519 AAAA' }], query);
        }
        if (method === 'POST' && path === 'load-balancers') {
            return this.createLoadBalancer(body);
        }
        if (method === 'GET' && parts[0] === 'load-balancers' && parts.length === 2) {
            return Object.hasOwn(this.loadBalancers, id) ? Http.response({ load_balancer: this.loadBalancers[id] }) : this.notFound();
        }
        if (method === 'PATCH' && parts[0] === 'load-balancers' && parts.length === 2) {
            return this.updateLoadBalancer(id, body);
        }
        if (method === 'DELETE' && parts[0] === 'load-balancers' && parts.length === 2) {
            return this.deleteLoadBalancer(id);
        }

        return this.notFound();
    }

    private createLoadBalancer(body: PhpArray): FakeResponse {
        const id = 'vultr-lb-' + (Object.keys(this.loadBalancers).length + 1);
        this.loadBalancers[id] = {
            id,
            label: strval(body.label ?? 'lb'),
            region: strval(body.region ?? 'ams'),
            ipv4: '198.51.100.' + (50 + Object.keys(this.loadBalancers).length),
            instances: listOf(body.instances),
            health_check: isPhpArray(body.health_check) ? body.health_check : [],
            forwarding_rules: listOf(body.forwarding_rules),
        };

        return Http.response({ load_balancer: this.loadBalancers[id] }, 202);
    }

    private updateLoadBalancer(id: string, body: PhpArray): FakeResponse {
        const lb = this.loadBalancers[id];
        if (lb === undefined) {
            return this.notFound();
        }
        this.loadBalancers[id] = {
            ...lb,
            instances: listOf(body.instances),
            health_check: isPhpArray(body.health_check) ? body.health_check : [],
            forwarding_rules: listOf(body.forwarding_rules),
        };

        return Http.response(null, 204);
    }

    private deleteLoadBalancer(id: string): FakeResponse {
        if (!Object.hasOwn(this.loadBalancers, id)) {
            return this.notFound();
        }
        delete this.loadBalancers[id];

        return Http.response(null, 204);
    }

    private notFound(): FakeResponse {
        return Http.response({ error: 'Not found', status: 404 }, 404);
    }

    private page(key: string, items: PhpArray[], query: PhpArray): FakeResponse {
        const per = intval(query.per_page ?? 100);
        const offset = query.cursor !== undefined && query.cursor !== null ? intval(Buffer.from(strval(query.cursor), 'base64').toString('latin1')) : 0;
        const chunk = arraySlice(items, offset, per);
        const next = offset + per < items.length ? Buffer.from(String(offset + per)).toString('base64') : '';

        return Http.response({ [key]: chunk, meta: { total: items.length, links: { next, prev: '' } } });
    }

    /** Reads an instance, letting a change that's under way land after a few reads. */
    private read(id: string): PhpArray {
        const pending = this.pending[id];
        if (pending !== undefined && pending.polls-- <= 0) {
            const apply = pending.apply;
            delete this.pending[id];
            apply();
        }

        return this.instances[id];
    }

    private later(id: string, apply: () => void): void {
        this.pending[id] = { polls: this.settlePolls, apply };
    }

    private create(body: PhpArray): FakeResponse {
        if (typeof body.user_data !== 'string' || base64DecodeStrict(body.user_data) === false) {
            return Http.response({ error: 'Invalid user_data. It must be base64 encoded.', status: 400 }, 400);
        }
        const id = FakeVultr.id(900 + this.next++);
        this.instance(id, strval(body.label), null, null, {
            plan: strval(body.plan),
            region: strval(body.region),
            status: 'pending',
            power_status: 'stopped',
            server_status: 'none',
            hostname: strval(body.hostname ?? body.label),
            tags: arrayCast(body.tags ?? []),
            default_password: 'v3ry-s3cret',
        });
        this.later(id, () => {
            const n = hexdec(id.slice(-3)) % 250;
            this.instances[id] = {
                ...this.instances[id],
                status: 'active',
                power_status: 'running',
                server_status: 'ok',
                main_ip: '203.0.113.' + n,
                v6_network: '2001:db8:' + n + '::',
                v6_main_ip: '2001:db8:' + n + '::1',
                v6_network_size: 64,
            };
        });

        return Http.response({ instance: this.instances[id] }, 202);
    }

    private upgrade(id: string, body: PhpArray): FakeResponse {
        const plan = strval(body.plan ?? '');
        if (!this.upgradesFor(id).includes(plan)) {
            return Http.response({ error: 'Invalid plan. Downgrades are not supported.', status: 400 }, 400);
        }
        this.instances[id].server_status = 'locked';
        this.later(id, () => {
            const spec = FakeVultr.plan(plan);
            this.instances[id] = { ...this.instances[id], plan, ram: spec.ram, disk: spec.disk, vcpu_count: spec.vcpu_count, server_status: 'ok' };
        });

        return Http.response({ instance: this.instances[id] }, 202);
    }

    private upgradesFor(id: string): string[] {
        const now = FakeVultr.plan(strval(this.instances[id].plan));
        const plans = ['vc2-1c-1gb', 'vc2-1c-2gb', 'vc2-2c-4gb', 'vc2-4c-8gb', 'voc-g-2c-8gb-50s'];

        return plans.filter((p) => FakeVultr.plan(p).disk >= now.disk && FakeVultr.plan(p).monthly_cost > now.monthly_cost);
    }

    private power(id: string, what: string): FakeResponse {
        this.instances[id].power_status = what === 'halt' ? 'stopped' : 'running';

        return Http.response(null, 204);
    }

    private deleteInstance(id: string): FakeResponse {
        delete this.instances[id];

        return Http.response(null, 204);
    }

    private takeSnapshot(body: PhpArray): FakeResponse {
        if (!Object.hasOwn(this.instances, strval(body.instance_id ?? ''))) {
            return Http.response({ error: 'Invalid instance_id', status: 400 }, 400);
        }
        const id = '5359435d-28b6-4ec5-ad8f-' + padInt(500 + this.next++, 12);
        this.snapshots[id] = FakeVultr.snapshotOf(id, strval(body.description ?? ''), 'pending', '2026-11-27T10:00:00+00:00');

        return Http.response({ snapshot: this.snapshots[id] }, 201);
    }

    private deleteSnapshot(id: string): FakeResponse {
        if (!Object.hasOwn(this.snapshots, id)) {
            return this.notFound();
        }
        delete this.snapshots[id];

        return Http.response(null, 204);
    }

    static snapshotOf(id: string, description: string, status = 'complete', created = '2026-11-20T09:00:00+00:00'): PhpArray {
        return {
            id,
            date_created: created,
            description,
            size: status === 'pending' ? 0 : 53687091200,
            compressed_size: status === 'pending' ? 0 : 2147483648,
            status,
            os_id: 2284,
            app_id: 0,
        };
    }

    static region(id: string): PhpArray {
        const cities: Record<string, [string, string, string]> = {
            ams: ['Amsterdam', 'NL', 'Europe'],
            fra: ['Frankfurt', 'DE', 'Europe'],
            ewr: ['New Jersey', 'US', 'North America'],
            lhr: ['London', 'GB', 'Europe'],
        };
        const [city, country, continent] = Object.hasOwn(cities, id) ? cities[id] : ['Somewhere', 'US', 'North America'];

        return { id, city, country, continent, options: ['ddos_protection'] };
    }

    static plan(id: string): PhpArray {
        const specs: Record<string, [number, number, number, number, string, string[]]> = {
            'vc2-1c-1gb': [1, 1024, 25, 5.0, 'vc2', ['ams', 'fra', 'ewr']],
            'vc2-1c-2gb': [1, 2048, 55, 10.0, 'vc2', ['ams', 'fra', 'ewr']],
            'vc2-2c-4gb': [2, 4096, 80, 20.0, 'vc2', ['ams', 'fra', 'ewr']],
            'vc2-4c-8gb': [4, 8192, 160, 40.0, 'vc2', ['fra', 'ewr']],
            'voc-g-2c-8gb-50s': [2, 8192, 50, 60.0, 'voc', ['ams', 'ewr']],
            'vcg-a100-1c-6g-4vram': [1, 6144, 70, 90.0, 'vcg', ['ewr']],
        };
        const [cpus, ram, disk, monthly, type, locations] = Object.hasOwn(specs, id) ? specs[id] : [1, 2048, 55, 10.0, 'vc2', ['ams']];

        return {
            id,
            vcpu_count: cpus,
            ram,
            disk,
            disk_count: 1,
            bandwidth: 2048,
            monthly_cost: monthly,
            hourly_cost: Math.round((monthly / 730) * 1e3) / 1e3,
            type,
            locations: [...locations],
            ...(type === 'vcg' ? { gpu_vram_gb: 4, gpu_type: 'NVIDIA_A100' } : {}),
        };
    }
}

/** sprintf('%0{width}d', $n). */
function padInt(n: number, width: number): string {
    const digits = String(Math.abs(Math.trunc(n)));

    return n < 0 ? '-' + digits.padStart(width - 1, '0') : digits.padStart(width, '0');
}

/** PHP hexdec(): reads the hex digits, ignoring anything else. */
function hexdec(value: string): number {
    const digits = value.replace(/[^0-9a-fA-F]/g, '');

    return digits === '' ? 0 : parseInt(digits, 16);
}

/** array_values((array) $value). */
function listOf(value: unknown): unknown[] {
    return (Array.isArray(value) ? [...value] : isPhpArray(value) ? Object.values(value) : value === null || value === undefined ? [] : [value]);
}
