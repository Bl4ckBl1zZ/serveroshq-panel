/**
 * Mirrors tests/Support/FakeDigitalOcean.php: a small stand-in for the DigitalOcean API,
 * so tests never call the real one. It keeps droplets, actions and snapshots, records
 * every call, and can be told to fail the next calls to a path.
 *
 *   const ocean = FakeDigitalOcean.install();
 *   ocean.droplet(101, 'web-1', '203.0.113.10');
 *   ocean.failNext('POST', 'droplets/101/actions', 422, { id: 'unprocessable_entity', message: 'Droplet already has a pending event.' });
 *   await Http.withToken(FakeDigitalOcean.TOKEN).get('https://api.digitalocean.com/v2/droplets/101');
 *   expect(ocean.called()).toEqual(['GET droplets/101']);
 *   expect(ocean.droplets.get(101)!.status).toBe('active');
 *
 * Droplets, actions and snapshots are keyed by their integer id in a `Map` (PHP keeps
 * insertion order for int keys, a JS object would not): `$do->droplets[101]['status']`
 * is `ocean.droplets.get(101)!.status`, `$do->snapshots[880] = ...` is `ocean.snapshots.set(880, ...)`.
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { parseStr } from '@/server/httpClient/php';
import { intval, strval, trim } from '@/server/laravel/php';
import { type PhpArray, arraySlice, isEmptyArray, isPhpArray, phpDecoded } from './support/cloudFakeArrays';

export interface FakeDigitalOceanAction {
    status: string;
    polls: number;
    type: string;
    droplet: number;
    failing: boolean;
    then?: (() => void) | null;
}

export interface FakeDigitalOceanCall {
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

export class FakeDigitalOcean {
    static readonly TOKEN = 'fake-digitalocean-token-for-tests';

    droplets = new Map<number, PhpArray>();

    loadBalancers = new Map<string, PhpArray>();

    actions = new Map<number, FakeDigitalOceanAction>();

    snapshots = new Map<number, PhpArray>();

    calls: FakeDigitalOceanCall[] = [];

    private failures: Record<string, Failure[]> = {};

    private nextAction = 300;

    private nextDroplet = 7000;

    private nextSnapshot = 88000;

    /** Polls an action answers "in-progress" before it finishes. */
    actionPolls = 0;

    failActions: string | null = null;

    shutdownPolls = 0;

    static install(strict = true): FakeDigitalOcean {
        const fake = new FakeDigitalOcean();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'api.digitalocean.com/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    droplet(id: number, name: string, ipv4: string | null, ipv6: string | null = null, overrides: PhpArray = {}): this {
        const size = FakeDigitalOcean.size(strval(overrides.size_slug ?? 's-1vcpu-2gb'));
        this.droplets.set(id, {
            id,
            name,
            memory: size.memory,
            vcpus: size.vcpus,
            disk: size.disk,
            locked: false,
            status: 'active',
            created_at: '2026-11-01T10:00:00Z',
            features: ['ipv6'],
            image: { id: 1, slug: 'ubuntu-24-04-x64', distribution: 'Ubuntu', name: '24.04 (LTS) x64' },
            size,
            size_slug: size.slug,
            networks: {
                v4: [
                    ipv4 === null ? null : { ip_address: ipv4, netmask: '255.255.240.0', gateway: '203.0.113.1', type: 'public' },
                    { ip_address: '10.110.0.' + (id % 250), netmask: '255.255.240.0', gateway: '10.110.0.1', type: 'private' },
                ].filter((network) => network !== null),
                v6: ipv6 === null ? [] : [{ ip_address: ipv6, netmask: 64, gateway: '2001:db8::1', type: 'public' }],
            },
            region: FakeDigitalOcean.region('ams3'),
            tags: [],
            snapshot_ids: [],
            ...overrides,
        });

        return this;
    }

    failNext(method: string, path: string, status: number, body: PhpArray = [], headers: Record<string, string> = {}): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body, headers });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => method === null || call.method === method).map((call) => call.method + ' ' + call.path);
    }

    /** The types of the droplet actions asked for, in order. */
    actionsAsked(): string[] {
        return this.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/actions')).map((call) => strval(call.body.type ?? ''));
    }

    bodyOf(method: string, path: string, type: string | null = null): PhpArray | null {
        for (const call of [...this.calls].reverse()) {
            if (call.method === method && call.path === path && (type === null || (call.body.type ?? null) === type)) {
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
            return Http.response(isEmptyArray(failure.body) ? { id: 'server_error', message: 'Server Error' } : failure.body, failure.status, failure.headers);
        }
        if (request.header('Authorization')[0] !== 'Bearer ' + FakeDigitalOcean.TOKEN) {
            return Http.response({ id: 'Unauthorized', message: 'Unable to authenticate you' }, 401);
        }

        return this.route(method, path, isPhpArray(body) ? body : [], query);
    }

    private route(method: string, path: string, body: PhpArray, query: PhpArray): FakeResponse {
        const parts = path.split('/');
        const id = intval(parts[1] ?? 0);

        if (method === 'GET' && path === 'account') {
            return Http.response({
                account: {
                    droplet_limit: 25,
                    floating_ip_limit: 3,
                    volume_limit: 100,
                    email: 'sam@example.com',
                    name: 'Sam',
                    uuid: 'b6fr89dbf6d9156cace5f3c78dc9851d957381ef',
                    email_verified: true,
                    status: 'active',
                    status_message: '',
                    team: { uuid: '5df3e3004a17e242b7c20ca6c9fc25b701a47ece', name: 'Acme' },
                },
            });
        }
        if (method === 'GET' && path === 'droplets') {
            return this.page('droplets', [...this.droplets.values()], query);
        }
        if (method === 'POST' && path === 'droplets') {
            return this.create(body);
        }
        if (method === 'GET' && parts[0] === 'droplets' && parts.length === 2) {
            return this.droplets.has(id) ? Http.response({ droplet: this.pollDroplet(id) }) : this.notFound();
        }
        if (method === 'DELETE' && parts[0] === 'droplets' && parts.length === 2) {
            return this.deleteDroplet(id);
        }
        if (method === 'POST' && parts[0] === 'droplets' && (parts[2] ?? null) === 'actions') {
            return this.dropletAction(id, body);
        }
        if (method === 'GET' && parts[0] === 'droplets' && (parts[2] ?? null) === 'actions') {
            const ids = [...this.actions.entries()].filter(([, action]) => action.droplet === id).map(([actionId]) => actionId);

            return this.page('actions', ids.reverse().map((actionId) => this.actionBody(actionId)), query);
        }
        if (method === 'GET' && parts[0] === 'droplets' && (parts[2] ?? null) === 'snapshots') {
            return this.droplets.has(id) ? this.page('snapshots', [...this.snapshots.values()].filter((snapshot) => (snapshot.droplet ?? null) === id), query) : this.notFound();
        }
        if (method === 'GET' && parts[0] === 'actions') {
            return this.actions.has(id) ? this.pollAction(id) : this.notFound();
        }
        if (method === 'DELETE' && parts[0] === 'snapshots') {
            return this.deleteSnapshot(id);
        }
        if (method === 'GET' && path === 'regions') {
            return this.page('regions', [FakeDigitalOcean.region('ams3'), FakeDigitalOcean.region('fra1'), FakeDigitalOcean.region('nyc1', false)], query);
        }
        if (method === 'GET' && path === 'sizes') {
            return this.page(
                'sizes',
                [
                    FakeDigitalOcean.size('s-1vcpu-1gb'),
                    FakeDigitalOcean.size('s-1vcpu-2gb'),
                    FakeDigitalOcean.size('s-2vcpu-4gb'),
                    FakeDigitalOcean.size('g-2vcpu-8gb'),
                    FakeDigitalOcean.size('s-4vcpu-8gb-retired', false),
                    FakeDigitalOcean.size('gpu-h100x1-80gb'),
                ],
                query,
            );
        }
        if (method === 'GET' && path === 'images') {
            return this.page('images', FakeDigitalOcean.distributionImages(), query);
        }
        if (method === 'GET' && path === 'account/keys') {
            return this.page('ssh_keys', [{ id: 512190, fingerprint: '3b:16:bf:e4', public_key: 'ssh-ed25519 AAAA', name: 'sam@laptop' }], query);
        }
        if (method === 'POST' && path === 'load_balancers') {
            return this.createLoadBalancer(body);
        }
        if (method === 'PUT' && parts[0] === 'load_balancers' && parts.length === 2) {
            return this.updateLoadBalancer(strval(parts[1]), body);
        }
        if (method === 'DELETE' && parts[0] === 'load_balancers' && parts.length === 2) {
            return this.deleteLoadBalancer(strval(parts[1]));
        }

        return this.notFound();
    }

    private createLoadBalancer(body: PhpArray): FakeResponse {
        const id = 'do-lb-' + (this.loadBalancers.size + 1);
        this.loadBalancers.set(id, {
            id,
            name: strval(body.name ?? 'lb'),
            ip: '198.51.100.' + (10 + this.loadBalancers.size),
            region: { slug: strval(body.region ?? 'ams3') },
            droplet_ids: listOf(body.droplet_ids),
            forwarding_rules: listOf(body.forwarding_rules),
            health_check: isPhpArray(body.health_check) ? body.health_check : [],
        });

        return Http.response({ load_balancer: this.loadBalancers.get(id) }, 202);
    }

    private updateLoadBalancer(id: string, body: PhpArray): FakeResponse {
        const lb = this.loadBalancers.get(id);
        if (lb === undefined) {
            return this.notFound();
        }
        this.loadBalancers.set(id, {
            ...lb,
            droplet_ids: listOf(body.droplet_ids),
            forwarding_rules: listOf(body.forwarding_rules),
            health_check: isPhpArray(body.health_check) ? body.health_check : [],
        });

        return Http.response({ load_balancer: this.loadBalancers.get(id) });
    }

    private deleteLoadBalancer(id: string): FakeResponse {
        if (!this.loadBalancers.has(id)) {
            return this.notFound();
        }
        this.loadBalancers.delete(id);

        return Http.response(null, 204);
    }

    private notFound(): FakeResponse {
        return Http.response({ id: 'not_found', message: 'The resource you were accessing could not be found.' }, 404);
    }

    private page(key: string, items: PhpArray[], query: PhpArray): FakeResponse {
        const per = intval(query.per_page ?? 20);
        const page = intval(query.page ?? 1);
        const chunk = arraySlice(items, (page - 1) * per, per);
        const last = Math.max(1, Math.ceil(items.length / Math.max(1, per)));
        const pages = page < last ? { next: `https://api.digitalocean.com/v2/${key}?page=` + (page + 1), last: `https://api.digitalocean.com/v2/${key}?page=${last}` } : [];

        return Http.response({ [key]: chunk, links: { pages }, meta: { total: items.length } });
    }

    private create(body: PhpArray): FakeResponse {
        if (body.user_data === undefined || body.user_data === null) {
            return Http.response({ id: 'unprocessable_entity', message: 'user_data is missing' }, 422);
        }
        const id = this.nextDroplet++;
        this.droplet(id, strval(body.name), null, null, {
            status: 'new',
            size_slug: strval(body.size),
            region: FakeDigitalOcean.region(strval(body.region)),
        });
        const action = this.action(id, 'create', false, () => {
            const droplet = this.vivify(id);
            droplet.status = 'active';
            droplet.networks ??= {};
            (droplet.networks.v4 ??= []).push({ ip_address: '203.0.113.' + (id % 250), netmask: '255.255.240.0', gateway: '203.0.113.1', type: 'public' });
            (droplet.networks.v6 ??= []).push({ ip_address: '2001:db8:' + id.toString(16) + '::1', netmask: 64, gateway: '2001:db8::1', type: 'public' });
        });

        return Http.response({ droplet: this.droplets.get(id), links: { actions: [{ id: action.id, rel: 'create', href: `https://api.digitalocean.com/v2/actions/${action.id}` }] } }, 202);
    }

    private dropletAction(id: number, body: PhpArray): FakeResponse {
        if (!this.droplets.has(id)) {
            return this.notFound();
        }
        const type = strval(body.type ?? '');

        if (type === 'resize' && this.vivify(id).status !== 'off') {
            return Http.response({ id: 'unprocessable_entity', message: 'Droplet is currently on. Please power it off to run this event.' }, 422);
        }

        let then: (() => void) | null;
        switch (type) {
            case 'shutdown':
                then = () => {
                    this.vivify(id).status = this.shutdownPolls > 0 ? 'active' : 'off';
                };
                break;
            case 'power_off':
                then = () => {
                    this.vivify(id).status = 'off';
                    this.shutdownPolls = 0;
                };
                break;
            case 'power_on':
            case 'reboot':
            case 'power_cycle':
                then = () => {
                    this.vivify(id).status = 'active';
                };
                break;
            case 'resize':
                then = () => {
                    const size = FakeDigitalOcean.size(strval(body.size));
                    this.droplets.set(id, { ...this.vivify(id), size, size_slug: size.slug, memory: size.memory, vcpus: size.vcpus });
                    if ((body.disk ?? false) === true) {
                        this.vivify(id).disk = size.disk;
                    }
                };
                break;
            case 'snapshot':
                then = () => {
                    const snapshot = this.nextSnapshot++;
                    const droplet = this.vivify(id);
                    this.snapshots.set(snapshot, FakeDigitalOcean.snapshotOf(snapshot, strval(body.name ?? ''), id, intval(droplet.disk)));
                    (droplet.snapshot_ids ??= []).push(snapshot);
                };
                break;
            default:
                then = null;
        }
        if (['shutdown', 'power_off'].includes(type) && then !== null) {
            then();
            then = null;
        }

        return Http.response({ action: this.action(id, type, type === this.failActions, then) }, 201);
    }

    /** `$this->droplets[$id]` written to: PHP creates the entry when it is gone. */
    private vivify(id: number): PhpArray {
        let droplet = this.droplets.get(id);
        if (droplet === undefined) {
            droplet = {};
            this.droplets.set(id, droplet);
        }

        return droplet;
    }

    private pollDroplet(id: number): PhpArray {
        const droplet = this.vivify(id);
        if (droplet.status === 'active' && this.shutdownPolls > 0 && this.shuttingDown(id)) {
            if (--this.shutdownPolls <= 0) {
                droplet.status = 'off';
            }
        }

        return this.vivify(id);
    }

    private shuttingDown(id: number): boolean {
        for (const action of [...this.actions.values()].reverse()) {
            if (action.droplet === id) {
                return action.type === 'shutdown';
            }
        }

        return false;
    }

    private action(droplet: number, type: string, failing = false, then: (() => void) | null = null): PhpArray {
        const id = this.nextAction++;
        this.actions.set(id, { status: 'in-progress', polls: this.actionPolls, type, droplet, failing, then });

        return this.actionBody(id);
    }

    private actionBody(id: number): PhpArray {
        const action = this.actions.get(id) as FakeDigitalOceanAction;

        return {
            id,
            status: action.status,
            type: action.type,
            started_at: '2026-11-27T10:00:00Z',
            completed_at: action.status === 'in-progress' ? null : '2026-11-27T10:01:00Z',
            resource_id: action.droplet,
            resource_type: 'droplet',
            region: FakeDigitalOcean.region('ams3'),
            region_slug: 'ams3',
        };
    }

    private pollAction(id: number): FakeResponse {
        const action = this.actions.get(id) as FakeDigitalOceanAction;
        if (action.status === 'in-progress') {
            if (action.polls > 0) {
                action.polls--;
            } else if (action.failing) {
                action.status = 'errored';
            } else {
                action.status = 'completed';
                if (action.then !== undefined && action.then !== null) {
                    action.then();
                }
            }
        }

        return Http.response({ action: this.actionBody(id) });
    }

    /** Finishes every action still in progress, like DigitalOcean would in a while. */
    settle(): void {
        for (const [id, action] of [...this.actions.entries()]) {
            while (action.status === 'in-progress') {
                action.polls = 0;
                this.pollAction(id);
            }
        }
    }

    private deleteDroplet(id: number): FakeResponse {
        if (!this.droplets.has(id)) {
            return this.notFound();
        }
        this.droplets.delete(id);

        return Http.response(null, 204);
    }

    private deleteSnapshot(id: number): FakeResponse {
        if (!this.snapshots.has(id)) {
            return this.notFound();
        }
        this.snapshots.delete(id);

        return Http.response(null, 204);
    }

    static snapshotOf(id: number, name: string, droplet: number, disk = 50, created = '2026-11-27T10:05:00Z'): PhpArray {
        return {
            id,
            name,
            regions: ['ams3'],
            created_at: created,
            resource_id: String(droplet),
            resource_type: 'droplet',
            min_disk_size: disk,
            size_gigabytes: 2.36,
            tags: [],
            droplet,
        };
    }

    static region(slug: string, available = true): PhpArray {
        const names: Record<string, string> = { ams3: 'Amsterdam 3', fra1: 'Frankfurt 1', nyc1: 'New York 1', lon1: 'London 1', sfo3: 'San Francisco 3' };

        return { name: names[slug] ?? slug.toUpperCase(), slug, features: ['backups', 'ipv6', 'metadata'], available, sizes: ['s-1vcpu-1gb', 's-1vcpu-2gb', 's-2vcpu-4gb'] };
    }

    static size(slug: string, available = true): PhpArray {
        const specs: Record<string, [number, number, number, number, number, string[]]> = {
            's-1vcpu-1gb': [1024, 1, 25, 6.0, 0.00893, ['ams3', 'fra1', 'nyc1']],
            's-1vcpu-2gb': [2048, 1, 50, 12.0, 0.01786, ['ams3', 'fra1', 'nyc1']],
            's-2vcpu-4gb': [4096, 2, 80, 24.0, 0.03571, ['ams3', 'fra1', 'nyc1']],
            'g-2vcpu-8gb': [8192, 2, 25, 63.0, 0.09375, ['ams3', 'nyc1']],
            's-4vcpu-8gb-retired': [8192, 4, 160, 48.0, 0.07143, ['ams3']],
            'gpu-h100x1-80gb': [245760, 20, 720, 2512.0, 3.39, ['ams3']],
        };
        const [memory, vcpus, disk, monthly, hourly, regions] = Object.hasOwn(specs, slug) ? specs[slug] : [2048, 1, 50, 12.0, 0.01786, ['ams3']];

        return {
            slug,
            memory,
            vcpus,
            disk,
            transfer: 2.0,
            price_monthly: monthly,
            price_hourly: hourly,
            regions: [...regions],
            available,
            description: slug.startsWith('s-') ? 'Basic' : slug.startsWith('gpu-') ? 'GPU' : 'General Purpose',
            ...(slug.startsWith('gpu-') ? { gpu_info: { count: 1, model: 'nvidia_h100' } } : {}),
        };
    }

    static distributionImages(): PhpArray[] {
        const image = (id: number, slug: string, distribution: string, name: string) => ({
            id,
            name,
            distribution,
            slug,
            public: true,
            regions: ['ams3', 'fra1', 'nyc1'],
            created_at: '2026-01-01T00:00:00Z',
            type: 'base',
            min_disk_size: 7,
            size_gigabytes: 2.4,
            description: '',
            tags: [],
            status: 'available',
        });

        return [
            image(1, 'ubuntu-22-04-x64', 'Ubuntu', '22.04 (LTS) x64'),
            image(2, 'ubuntu-24-04-x64', 'Ubuntu', '24.04 (LTS) x64'),
            image(3, 'ubuntu-25-04-x64', 'Ubuntu', '25.04 x64'),
            image(4, 'debian-12-x64', 'Debian', '12 x64'),
            image(5, 'fedora-41-x64', 'Fedora', '41 x64'),
        ];
    }
}

/** array_values((array) $value). */
function listOf(value: unknown): unknown[] {
    return (Array.isArray(value) ? [...value] : isPhpArray(value) ? Object.values(value) : value === null || value === undefined ? [] : [value]);
}
