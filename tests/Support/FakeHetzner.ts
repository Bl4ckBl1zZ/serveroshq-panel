/**
 * Mirrors tests/Support/FakeHetzner.php: a small stand-in for the Hetzner Cloud API, so
 * tests never call the real one. It keeps servers, actions and snapshots, records every
 * call, and can be told to fail the next calls to a path.
 *
 *   const hetzner = FakeHetzner.install();
 *   hetzner.server(42, 'web-1', '203.0.113.10');
 *   hetzner.failNext('POST', 'servers/42/actions/change_type', 422);
 *   await Http.withToken(FakeHetzner.TOKEN).get('https://api.hetzner.cloud/v1/servers/42');
 *   expect(hetzner.called()).toEqual(['GET servers/42']);
 *   expect(hetzner.servers.get(42)!.status).toBe('running');
 *
 * Servers, actions and images are keyed by their integer id in a `Map` (PHP keeps
 * insertion order for int keys, a JS object would not): `$hetzner->servers[42]['status']`
 * is `hetzner.servers.get(42)!.status`, `unset($hetzner->servers[44])` is `hetzner.servers.delete(44)`.
 */
import { crc32 } from 'node:zlib';
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { parseStr } from '@/server/httpClient/php';
import { intval, strval, trim } from '@/server/laravel/php';
import { type PhpArray, arrayReplaceRecursive, arraySlice, isEmptyArray, isPhpArray, phpDecoded } from './support/cloudFakeArrays';

export interface FakeHetznerAction {
    status: string;
    polls: number;
    error: string | null;
    then?: (() => void) | null;
}

export interface FakeHetznerCall {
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

export class FakeHetzner {
    static readonly TOKEN = 'hz-test-token-0123456789abcdefghijklmnopqrstuvwxyz0123456789ABCD';

    servers = new Map<number, PhpArray>();

    loadBalancers = new Map<number, PhpArray>();

    private loadBalancersMade = 0;

    actions = new Map<number, FakeHetznerAction>();

    images = new Map<number, PhpArray>();

    calls: FakeHetznerCall[] = [];

    private failures: Record<string, Failure[]> = {};

    private nextAction = 100;

    private nextServer = 900;

    private nextImage = 5000;

    /** Polls an action answers "running" before it finishes. */
    actionPolls = 0;

    failActions: string | null = null;

    shutdownPolls = 0;

    static install(strict = true): FakeHetzner {
        const fake = new FakeHetzner();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'api.hetzner.cloud/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    server(id: number, name: string, ipv4: string | null, ipv6: string | null = null, overrides: PhpArray = {}): this {
        this.servers.set(
            id,
            arrayReplaceRecursive(
                {
                    id,
                    name,
                    status: 'running',
                    created: '2026-11-01T10:00:00+00:00',
                    public_net: {
                        ipv4: ipv4 === null ? null : { ip: ipv4, blocked: false, dns_ptr: '' },
                        ipv6: ipv6 === null ? null : { ip: ipv6, blocked: false, dns_ptr: [] },
                    },
                    server_type: FakeHetzner.type('cx22'),
                    location: FakeHetzner.location('fsn1'),
                    primary_disk_size: 40,
                    image: { id: 1, name: 'ubuntu-24.04' },
                },
                overrides,
            ),
        );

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
        const path = trim(url.path.substring('/v1'.length), '/');
        const query = phpDecoded(parseStr(url.query));
        const method = request.method().toUpperCase();
        const body: unknown = phpDecoded(request.data());
        this.calls.push({ method, path, body: isPhpArray(body) ? body : [], query });

        const key = method + ' ' + path;
        const failure = (this.failures[key] ?? []).shift();
        if (failure !== undefined) {
            return Http.response(isEmptyArray(failure.body) ? { error: { code: 'server_error', message: 'Boom' } } : failure.body, failure.status, failure.headers);
        }
        if (request.header('Authorization')[0] !== 'Bearer ' + FakeHetzner.TOKEN) {
            return Http.response({ error: { code: 'unauthorized', message: 'unable to authenticate' } }, 401);
        }

        return this.route(method, path, isPhpArray(body) ? body : [], query);
    }

    private route(method: string, path: string, body: PhpArray, query: PhpArray): FakeResponse {
        const parts = path.split('/');

        if (method === 'GET' && path === 'servers') {
            return this.page('servers', [...this.servers.values()], query);
        }
        if (method === 'POST' && path === 'servers') {
            return this.create(body);
        }
        if (method === 'GET' && parts[0] === 'servers' && parts.length === 2) {
            return this.servers.has(intval(parts[1]))
                ? Http.response({ server: this.pollServer(intval(parts[1])) })
                : Http.response({ error: { code: 'not_found', message: 'server not found' } }, 404);
        }
        if (method === 'DELETE' && parts[0] === 'servers' && parts.length === 2) {
            return this.deleteServer(intval(parts[1]));
        }
        if (method === 'POST' && parts[0] === 'servers' && (parts[2] ?? null) === 'actions') {
            return this.serverAction(intval(parts[1]), strval(parts[3]), body);
        }
        if (method === 'GET' && parts[0] === 'actions') {
            return this.pollAction(intval(parts[1]));
        }
        if (method === 'GET' && path === 'locations') {
            return this.page('locations', [FakeHetzner.location('fsn1'), FakeHetzner.location('hel1')], query);
        }
        if (method === 'GET' && path === 'server_types') {
            return this.page(
                'server_types',
                [FakeHetzner.type('cx22'), FakeHetzner.type('cx32'), FakeHetzner.type('cx42'), FakeHetzner.type('cax11'), FakeHetzner.type('cx11', true)],
                query,
            );
        }
        if (method === 'GET' && path === 'images') {
            return this.page('images', (query.type ?? null) === 'snapshot' ? [...this.images.values()] : FakeHetzner.systemImages(), query);
        }
        if (method === 'DELETE' && parts[0] === 'images') {
            return this.deleteImage(intval(parts[1]));
        }
        if (method === 'GET' && path === 'ssh_keys') {
            return this.page('ssh_keys', [{ id: 7, name: 'sam@laptop', fingerprint: 'aa:bb', public_key: 'ssh-ed25519 AAAA', labels: [], created: '2026-01-01T00:00:00+00:00' }], query);
        }
        if (method === 'GET' && path === 'pricing') {
            return Http.response({ pricing: { currency: 'EUR', vat_rate: '19.00' } });
        }
        if (method === 'POST' && path === 'load_balancers') {
            return this.createLoadBalancer(body);
        }
        if (method === 'GET' && parts[0] === 'load_balancers' && parts.length === 2) {
            const lb = this.loadBalancers.get(intval(parts[1]));
            return lb !== undefined
                ? Http.response({ load_balancer: lb })
                : Http.response({ error: { code: 'not_found', message: 'load balancer not found' } }, 404);
        }
        if (method === 'DELETE' && parts[0] === 'load_balancers' && parts.length === 2) {
            return this.deleteLoadBalancer(intval(parts[1]));
        }
        if (method === 'POST' && parts[0] === 'load_balancers' && (parts[2] ?? null) === 'actions') {
            return this.loadBalancerAction(intval(parts[1]), strval(parts[3]), body);
        }

        return Http.response({ error: { code: 'not_found', message: 'not found' } }, 404);
    }

    private page(key: string, items: PhpArray[], query: PhpArray): FakeResponse {
        const per = intval(query.per_page ?? 25);
        const page = intval(query.page ?? 1);
        const chunk = arraySlice(items, (page - 1) * per, per);
        const last = Math.max(1, Math.ceil(items.length / Math.max(1, per)));

        return Http.response({
            [key]: chunk,
            meta: {
                pagination: {
                    page,
                    per_page: per,
                    previous_page: page > 1 ? page - 1 : null,
                    next_page: page < last ? page + 1 : null,
                    last_page: last,
                    total_entries: items.length,
                },
            },
        });
    }

    private create(body: PhpArray): FakeResponse {
        const id = this.nextServer++;
        this.server(id, strval(body.name), '203.0.113.' + (id % 250), '2001:db8:' + id.toString(16) + '::/64', {
            status: 'initializing',
            server_type: FakeHetzner.type(strval(body.server_type)),
            location: FakeHetzner.location(strval(body.location)),
        });
        const action = this.action(false, () => {
            this.vivify(id).status = 'running';
        });

        return Http.response({ server: this.servers.get(id), action, next_actions: [], root_password: null }, 201);
    }

    private serverAction(id: number, action: string, body: PhpArray): FakeResponse {
        if (!this.servers.has(id)) {
            return Http.response({ error: { code: 'not_found', message: 'server not found' } }, 404);
        }

        if (action === 'change_type' && this.vivify(id).status !== 'off') {
            return Http.response({ error: { code: 'server_not_stopped', message: 'server must be stopped' } }, 422);
        }

        if (action === 'create_image') {
            const image = {
                id: this.nextImage++,
                type: 'snapshot',
                status: 'creating',
                name: null,
                description: strval(body.description ?? ''),
                image_size: null,
                disk_size: 40,
                created: '2026-11-27T10:00:00+00:00',
                created_from: { id, name: this.vivify(id).name },
            };
            this.images.set(image.id, image);

            return Http.response({ image, action: this.action() }, 201);
        }

        let then: (() => void) | null;
        switch (action) {
            case 'shutdown':
                then = () => {
                    this.vivify(id).status = this.shutdownPolls > 0 ? 'stopping' : 'off';
                };
                break;
            case 'poweroff':
                then = () => {
                    this.vivify(id).status = 'off';
                    this.shutdownPolls = 0;
                };
                break;
            case 'poweron':
            case 'reboot':
            case 'reset':
                then = () => {
                    this.vivify(id).status = 'running';
                };
                break;
            case 'change_type':
                then = () => {
                    this.vivify(id).server_type = FakeHetzner.type(strval(body.server_type));
                };
                break;
            default:
                then = null;
        }
        if (['shutdown', 'poweroff'].includes(action) && then !== null) {
            then();
            then = null;
        }

        return Http.response({ action: this.action(action === this.failActions, then) }, 201);
    }

    /** `$this->servers[$id]` written to: PHP creates the entry when it is gone. */
    private vivify(id: number): PhpArray {
        let server = this.servers.get(id);
        if (server === undefined) {
            server = {};
            this.servers.set(id, server);
        }

        return server;
    }

    private pollServer(id: number): PhpArray {
        const server = this.vivify(id);
        if (server.status === 'stopping') {
            if (this.shutdownPolls-- <= 0) {
                server.status = 'off';
            }
        }

        return server;
    }

    private action(failing = false, then: (() => void) | null = null): PhpArray {
        const id = this.nextAction++;
        this.actions.set(id, { status: 'running', polls: this.actionPolls, error: failing ? 'cannot change to this server type' : null, then });

        return { id, command: 'x', status: 'running', progress: 0, started: '2026-11-27T10:00:00+00:00', finished: null, resources: [], error: null };
    }

    private pollAction(id: number): FakeResponse {
        const action = this.actions.get(id);
        if (action === undefined) {
            return Http.response({ error: { code: 'not_found', message: 'action not found' } }, 404);
        }
        if (action.status === 'running') {
            if (action.polls > 0) {
                action.polls--;
            } else if (action.error !== null) {
                action.status = 'error';
            } else {
                action.status = 'success';
                if (action.then !== undefined && action.then !== null) {
                    action.then();
                }
            }
        }

        return Http.response({
            action: {
                id,
                command: 'x',
                status: action.status,
                progress: action.status === 'running' ? 50 : 100,
                started: '2026-11-27T10:00:00+00:00',
                finished: null,
                resources: [],
                error: action.status === 'error' ? { code: 'action_failed', message: action.error } : null,
            },
        });
    }

    private deleteServer(id: number): FakeResponse {
        this.servers.delete(id);

        return Http.response({ action: this.action() });
    }

    private deleteImage(id: number): FakeResponse {
        this.images.delete(id);

        return Http.response(null, 204);
    }

    static location(name: string): PhpArray {
        const cities: Record<string, [string, string, string]> = {
            fsn1: ['Falkenstein', 'DE', 'eu-central'],
            hel1: ['Helsinki', 'FI', 'eu-central'],
            nbg1: ['Nuremberg', 'DE', 'eu-central'],
        };
        const [city, country, zone] = Object.hasOwn(cities, name) ? cities[name] : ['Somewhere', 'DE', 'eu-central'];

        return { id: crc32(name) % 100, name, description: `${city} DC`, country, city, latitude: 50.0, longitude: 12.0, network_zone: zone };
    }

    static type(name: string, deprecated = false): PhpArray {
        const specs: Record<string, [number, number, number, number, string]> = {
            cx11: [1, 2.0, 20, 3.29, 'x86'],
            cx22: [2, 4.0, 40, 4.59, 'x86'],
            cx32: [4, 8.0, 80, 7.59, 'x86'],
            cx42: [8, 16.0, 160, 18.59, 'x86'],
            cax11: [2, 4.0, 40, 4.49, 'arm'],
        };
        const [cores, memory, disk, monthly, arch] = Object.hasOwn(specs, name) ? specs[name] : [2, 4.0, 40, 5.0, 'x86'];
        const price = (location: string) => ({
            location,
            price_hourly: { net: '0.0070000000', gross: '0.0083300000' },
            price_monthly: { net: strval(Math.round((monthly / 1.19) * 1e4) / 1e4), gross: strval(monthly) },
            included_traffic: 21990232555520,
            price_per_tb_traffic: { net: '1.0000000000', gross: '1.1900000000' },
        });

        return {
            id: crc32(name) % 1000,
            name,
            description: name.toUpperCase(),
            cores,
            memory,
            disk,
            prices: [price('fsn1'), price('hel1')],
            storage_type: 'local',
            cpu_type: 'shared',
            category: 'cost_optimized',
            architecture: arch,
            deprecation: deprecated ? { announced: '2026-01-01T00:00:00+00:00', unavailable_after: '2026-06-01T00:00:00+00:00' } : null,
            locations: [
                { id: 1, name: 'fsn1', deprecation: null, recommended: true, available: true },
                { id: 3, name: 'hel1', deprecation: null, recommended: false, available: name !== 'cx42' },
            ],
        };
    }

    static systemImages(): PhpArray[] {
        const image = (id: number, name: string, flavor: string, version: string, arch = 'x86') => ({
            id,
            type: 'system',
            status: 'available',
            name,
            description: flavor.charAt(0).toUpperCase() + flavor.slice(1) + ' ' + version,
            image_size: null,
            disk_size: 5,
            created: '2026-01-01T00:00:00+00:00',
            created_from: null,
            bound_to: null,
            os_flavor: flavor,
            os_version: version,
            rapid_deploy: true,
            protection: { delete: false },
            deprecation: null,
            deleted: null,
            labels: [],
            architecture: arch,
        });

        return [
            image(1, 'ubuntu-22.04', 'ubuntu', '22.04'),
            image(2, 'ubuntu-24.04', 'ubuntu', '24.04'),
            image(3, 'ubuntu-25.04', 'ubuntu', '25.04'),
            image(4, 'debian-12', 'debian', '12'),
            image(5, 'ubuntu-24.04', 'ubuntu', '24.04', 'arm'),
            image(6, 'rocky-9', 'rocky', '9'),
        ];
    }

    private createLoadBalancer(body: PhpArray): FakeResponse {
        const id = 500 + ++this.loadBalancersMade;
        const lb: PhpArray = {
            id,
            name: strval(body.name ?? 'lb'),
            public_net: { ipv4: { ip: '198.51.100.' + (id % 250) } },
            targets: Array.isArray(body.targets) ? [...body.targets] : isPhpArray(body.targets) ? Object.values(body.targets) : [],
            services: Array.isArray(body.services) ? [...body.services] : isPhpArray(body.services) ? Object.values(body.services) : [],
            location: { name: strval(body.location ?? 'fsn1') },
        };
        this.loadBalancers.set(id, lb);

        return Http.response({ load_balancer: lb }, 201);
    }

    private loadBalancerAction(id: number, action: string, body: PhpArray): FakeResponse {
        const lb = this.loadBalancers.get(id);
        if (lb === undefined) {
            return Http.response({ error: { code: 'not_found', message: 'load balancer not found' } }, 404);
        }
        const list = (value: unknown): PhpArray[] => (Array.isArray(value) ? value : isPhpArray(value) ? Object.values(value) : []) as PhpArray[];
        let targets = list(lb.targets);
        if (action === 'add_target') {
            targets.push(body);
        } else if (action === 'add_service') {
            lb.services = [...list(lb.services), body];
        } else if (action === 'update_service') {
            lb.services = list(lb.services).map((service) => (intval(service.listen_port ?? 0) === intval(body.listen_port ?? -1) ? { ...service, ...body } : service));
        } else if (action === 'remove_target') {
            const dig = (value: unknown, a: string, b: string): unknown => (isPhpArray(value) && isPhpArray(value[a]) ? (value[a] as PhpArray)[b] : undefined);
            targets = targets.filter((t) => {
                if ((body.type ?? null) === 'server') {
                    return (t.type ?? null) !== 'server' || intval(dig(t, 'server', 'id') ?? 0) !== intval(dig(body, 'server', 'id') ?? 0);
                }

                return (t.type ?? null) !== 'ip' || strval(dig(t, 'ip', 'ip') ?? '') !== strval(dig(body, 'ip', 'ip') ?? '');
            });
        }
        lb.targets = targets;

        return Http.response({ action: { id: 9000 + this.calls.length, status: 'success' } });
    }

    private deleteLoadBalancer(id: number): FakeResponse {
        if (!this.loadBalancers.has(id)) {
            return Http.response({ error: { code: 'not_found', message: 'load balancer not found' } }, 404);
        }
        this.loadBalancers.delete(id);

        return Http.response(null, 204);
    }
}
