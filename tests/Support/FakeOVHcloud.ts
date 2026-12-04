/**
 * Mirrors tests/Support/FakeOVHcloud.php.
 *
 * A small stand-in for the OVHcloud API v1, so tests never call the real
 * one. Like OVHcloud, it checks every signed call: the application and
 * consumer keys, a timestamp on its own clock (which runs ahead of ours, so
 * /auth/time has to be used) and the "$1$" SHA1 signature of the request as
 * it arrived. It keeps one account's Public Cloud projects, instances,
 * snapshots and dedicated servers, records every call, can refuse calls the
 * keys weren't granted and can fail the next calls to a path. Instances have
 * no actions: changes show on the instance after a few reads.
 *
 *   const ovh = FakeOVHcloud.install().instance(FakeOVHcloud.id(1), 'web-1', '203.0.113.10');
 *   ovh.denied.push('GET dedicated/server*');
 *   ovh.failNext('POST', `cloud/project/${FakeOVHcloud.PROJECT}/instance`, 500);
 *   expect(ovh.called('POST')).toEqual([...]);
 */
import { createHash } from 'node:crypto';
import { type FakeResponse, Http, type Request, parseStr } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { time } from '@/server/laravel/clock';
import { intval, strval } from '@/server/laravel/php';
import { OVHcloudClient } from './support/OVHcloudClient';
import { has, isEmptyArray, isPhpArray } from './support/phpFakeHelpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

type Params = Record<string, Json>;

/** vcpus, ram GB, disk GB, type, regions, hourly price, osType, regions where it's out of stock */
type Flavor = [number, number, number, string, string[], number, string, string[]];

interface Call {
    method: string;
    host: string;
    path: string;
    query: Params;
    body: Params;
    raw: string;
    headers: Record<string, string>;
}

interface Dedicated {
    detail: Params;
    hardware: Params;
    ips: string[];
}

function md5(value: string): string {
    return createHash('md5').update(value, 'utf8').digest('hex');
}

/** PHP `==` for the scalars Collection::firstWhere compares. */
function looseEquals(a: unknown, b: unknown): boolean {
    if (a === null || a === undefined || b === null || b === undefined) {
        const other = a === null || a === undefined ? b : a;
        return other === null || other === undefined || other === '' || other === false || other === 0 || (Array.isArray(other) && other.length === 0);
    }
    if (typeof a === 'boolean' || typeof b === 'boolean') return Boolean(a) === Boolean(b);
    const numeric = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(v));
    if ((typeof a === 'number' || typeof b === 'number' || (typeof a === 'string' && typeof b === 'string')) && numeric(a) && numeric(b)) {
        return Number(a) === Number(b);
    }
    if (typeof a === 'number' || typeof b === 'number') return String(a) === String(b);
    return a === b;
}

/** `collect($items)->firstWhere($key, $value)`. */
function firstWhere(items: Params[], key: string, value: unknown): Params | null {
    return items.find((item) => looseEquals(item[key], value)) ?? null;
}

/** `array_diff_key($row, ['instance' => true])`. */
function withoutInstance(row: Params): Params {
    const copy = { ...row };
    delete copy.instance;
    return copy;
}

export class FakeOVHcloud {
    static readonly APPLICATION_KEY = 'fakeovhcloudappkey';

    static readonly APPLICATION_SECRET = 'fakeovhcloudappsecretfortests';

    static readonly CONSUMER_KEY = 'fakeovhcloudconsumerkeyfortests';

    static readonly PROJECT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

    static readonly CLOCK_AHEAD = 1234;

    static readonly HOSTS: Record<string, string> = { 'ovh-eu': 'eu.api.ovh.com', 'ovh-ca': 'ca.api.ovh.com', 'ovh-us': 'api.us.ovhcloud.com' };

    static readonly REGIONS: Record<string, [string, string, string]> = {
        GRA11: ['GRA', 'fr', 'EU'],
        SBG5: ['SBG', 'fr', 'EU'],
        BHS5: ['BHS', 'ca', 'NA'],
    };

    /** name => [vcpus, ram GB, disk GB, type, regions, hourly price, osType, regions where it's out of stock] */
    static readonly FLAVORS: Record<string, Flavor> = {
        'd2-2': [1, 2, 25, 'ovh.d2', ['GRA11', 'SBG5', 'BHS5'], 0.0099, 'linux', []],
        'd2-4': [2, 4, 50, 'ovh.d2', ['GRA11', 'SBG5'], 0.0198, 'linux', []],
        'b2-7': [2, 7, 50, 'ovh.ssd.eg', ['GRA11', 'SBG5', 'BHS5'], 0.0681, 'linux', []],
        'b2-15': [4, 15, 100, 'ovh.ssd.eg', ['GRA11', 'SBG5', 'BHS5'], 0.1364, 'linux', ['BHS5']],
        'c2-7': [2, 7, 50, 'ovh.ssd.cpu', ['GRA11'], 0.0827, 'linux', []],
        'b2-7-flex': [2, 7, 50, 'ovh.ssd.eg', ['GRA11'], 0.075, 'linux', []],
        'b2-15-flex': [4, 15, 50, 'ovh.ssd.eg', ['GRA11'], 0.15, 'linux', []],
        'win-b2-7': [2, 7, 50, 'ovh.ssd.eg', ['GRA11'], 0.12, 'windows', []],
        't1-45': [8, 45, 400, 'ovh.ssd.gpu', ['GRA11'], 1.9, 'linux', []],
    };

    static readonly IMAGES = ['Ubuntu 22.04', 'Ubuntu 24.04', 'Ubuntu 25.04', 'Debian 12', 'Debian 11', 'Ubuntu 24.04 - Docker', 'AlmaLinux 9'];

    projects: Record<string, { description: string; status: string }> = { [FakeOVHcloud.PROJECT]: { description: 'Acme production', status: 'ok' } };

    instances: Record<string, Params> = {};

    snapshots: Record<string, Params> = {};

    dedicated: Record<string, Dedicated> = {};

    /** calls the keys weren't granted, like "GET dedicated/server" (a trailing * matches the rest) */
    denied: string[] = [];

    calls: Call[] = [];

    settlePolls = 1;

    catalogueDown = false;

    clockReads = 0;

    private pending: Record<string, { polls: number; apply: () => void }> = {};

    private failures: Record<string, { status: number; body: Params }[]> = {};

    private next = 1;

    static install(strict = true): FakeOVHcloud {
        const fake = new FakeOVHcloud();
        if (strict) {
            Http.preventStrayRequests();
        }
        const handler = (request: Request) => fake.handle(request);
        Http.fake(Object.fromEntries(Object.values(FakeOVHcloud.HOSTS).map((host) => [host + '/*', handler])));

        return fake;
    }

    static credentials(endpoint = 'ovh-eu', project = ''): Record<string, string> {
        return {
            endpoint,
            application_key: FakeOVHcloud.APPLICATION_KEY,
            application_secret: FakeOVHcloud.APPLICATION_SECRET,
            consumer_key: FakeOVHcloud.CONSUMER_KEY,
            project,
        };
    }

    static id(n: number): string {
        return '0f6a1c2e-4b3d-4e5f-9a8b-' + String(n).padStart(12, '0');
    }

    static flavorId(region: string, name: string): string {
        const hash = md5(region + '/' + name);

        return hash.slice(0, 8) + '-' + hash.slice(8, 12) + '-' + hash.slice(12, 16) + '-' + hash.slice(16, 20) + '-' + hash.slice(20, 32);
    }

    static imageId(region: string, name: string): string {
        return FakeOVHcloud.flavorId(region, 'image:' + name);
    }

    instance(id: string, name: string, ipv4: string | null, ipv6: string | null = null, overrides: Params = {}): this {
        const region = strval(overrides.region ?? 'GRA11');
        const flavor = strval(overrides.flavor ?? 'b2-7');
        const rest: Params = { ...overrides };
        delete rest.flavor;
        this.instances[id] = {
            id,
            name,
            ipAddresses: [
                ipv4 === null ? null : { ip: ipv4, type: 'public', version: 4, networkId: 'ext-net', gatewayIp: '203.0.113.1' },
                ipv6 === null ? null : { ip: ipv6, type: 'public', version: 6, networkId: 'ext-net', gatewayIp: null },
                { ip: '10.1.0.' + this.next, type: 'private', version: 4, networkId: 'vrack', gatewayIp: null },
            ].filter((address) => address !== null),
            flavorId: FakeOVHcloud.flavorId(region, flavor),
            imageId: FakeOVHcloud.imageId(region, 'Ubuntu 24.04'),
            sshKeyId: null,
            created: '2026-11-01T10:00:00Z',
            region,
            monthlyBilling: null,
            status: 'ACTIVE',
            planCode: flavor + '.consumption',
            operationIds: [],
            currentMonthOutgoingTraffic: null,
            availabilityZone: null,
            rescuePassword: null,
            ...rest,
        };

        return this;
    }

    dedicatedServer(name: string, ip: string, datacenter = 'rbx8', power = 'poweron'): this {
        this.dedicated[name] = {
            detail: {
                name,
                ip,
                datacenter,
                commercialRange: 'rise-1',
                powerState: power,
                state: 'ok',
                reverse: name,
                os: 'ubuntu2404-server_64',
                serverId: 4242,
                monitoring: true,
                rack: 'G101A01',
                linkSpeed: 1000,
                professionalUse: false,
                supportLevel: 'pro',
                bootId: 1,
                region: 'eu-west-rbx',
                availabilityZone: 'eu-west-rbx-a',
            },
            hardware: {
                description: 'RISE-1 - Intel Xeon-E 2386G',
                numberOfProcessors: 1,
                coresPerProcessor: 6,
                threadsPerProcessor: 12,
                memorySize: { unit: 'MB', value: 32768 },
                processorArchitecture: 'coffeelake',
                processorName: 'Xeon-E 2386G',
                diskGroups: [{ numberOfDisks: 2, diskSize: { unit: 'GB', value: 512 }, diskType: 'NVME', raidController: null }],
            },
            ips: [ip + '/32', '2001:41d0:303:1a00::/56'],
        };

        return this;
    }

    failNext(method: string, path: string, status: number, body: Params = []): this {
        const key = method.toUpperCase() + ' ' + path;
        (this.failures[key] ??= []).push({ status, body });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => (method === null || call.method === method) && call.path !== 'auth/time').map((call) => call.method + ' ' + call.path);
    }

    bodyOf(method: string, path: string): Params | null {
        for (const call of [...this.calls].reverse()) {
            if (call.method === method && call.path === path) {
                return call.body;
            }
        }

        return null;
    }

    queryOf(method: string, path: string): Params | null {
        for (const call of [...this.calls].reverse()) {
            if (call.method === method && call.path === path) {
                return call.query;
            }
        }

        return null;
    }

    handle(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const host = url.host;
        const path = url.path.slice('/1.0'.length).replace(/^\/+|\/+$/g, '');
        const parsed = parseStr(url.query);
        const query: Params = isEmptyArray(parsed) ? [] : parsed;
        const method = request.method().toUpperCase();
        const raw = request.body();
        let body: Json = [];
        if (raw !== '') {
            try {
                body = JSON.parse(raw);
            } catch {
                body = null;
            }
        }
        const headers: Record<string, string> = {};
        for (const name of ['X-Ovh-Application', 'X-Ovh-Consumer', 'X-Ovh-Timestamp', 'X-Ovh-Signature']) {
            if (request.hasHeader(name)) {
                headers[name] = request.header(name)[0];
            }
        }
        this.calls.push({ method, host, path, query, body: isPhpArray(body) && !isEmptyArray(body) ? body : [], raw, headers });

        if (path === 'auth/time') {
            this.clockReads++;

            return Http.response(String(this.now()));
        }
        if (path === 'order/catalog/public/cloud') {
            if (Object.keys(headers).length > 0) {
                return this.error(400, 'BAD_REQUEST', 'The catalogue is public, so it never takes keys');
            }

            return this.catalogueDown ? this.error(503, 'SERVICE_UNAVAILABLE', 'Service unavailable') : Http.response(this.catalogue(strval(query.ovhSubsidiary ?? '')));
        }

        const key = method + ' ' + path;
        if ((this.failures[key] ?? []).length > 0) {
            const failure = this.failures[key].shift() as { status: number; body: Params };

            return isEmptyArray(failure.body) ? this.error(failure.status, 'INTERNAL', 'Internal server error') : Http.response(failure.body, failure.status);
        }
        if ((headers['X-Ovh-Application'] ?? null) !== FakeOVHcloud.APPLICATION_KEY) {
            return this.error(403, 'INVALID_KEY', 'This application key is invalid');
        }
        if ((headers['X-Ovh-Consumer'] ?? null) !== FakeOVHcloud.CONSUMER_KEY) {
            return this.error(403, 'INVALID_CREDENTIAL', 'This credential does not exist');
        }
        const timestamp = intval(headers['X-Ovh-Timestamp'] ?? 0);
        if (Math.abs(timestamp - this.now()) > 30) {
            return this.error(400, 'QUERY_TIME_OUT', 'Query out of time');
        }
        if ((headers['X-Ovh-Signature'] ?? null) !== OVHcloudClient.signature(FakeOVHcloud.APPLICATION_SECRET, FakeOVHcloud.CONSUMER_KEY, method, request.url(), raw, timestamp)) {
            return this.error(400, 'INVALID_SIGNATURE', 'Invalid signature');
        }
        for (const rule of this.denied) {
            if (rule === key || (rule.endsWith('*') && key.startsWith(rule.slice(0, -1)))) {
                return this.error(403, 'NOT_GRANTED_CALL', 'This call has not been granted');
            }
        }

        return this.route(method, path, isPhpArray(body) && !isEmptyArray(body) ? body : [], query);
    }

    now(): number {
        return time() + FakeOVHcloud.CLOCK_AHEAD;
    }

    private route(method: string, path: string, body: Params, query: Params): FakeResponse {
        const parts = path.split('/');
        if (method === 'GET' && path === 'me') {
            return Http.response({
                nichandle: 'sr12345-ovh',
                email: 'sam@example.com',
                firstname: 'Sam',
                name: 'Rivera',
                ovhSubsidiary: 'FR',
                currency: { code: 'EUR', symbol: '€' },
                state: 'complete',
            });
        }
        if (parts[0] === 'dedicated') {
            return this.dedicatedRoute(method, parts);
        }
        if (parts[0] !== 'cloud' || (parts[1] ?? null) !== 'project') {
            return this.notFound();
        }
        if (method === 'GET' && parts.length === 2) {
            return Http.response(Object.keys(this.projects));
        }
        const project = parts[2] ?? '';
        if (!has(this.projects, project)) {
            return this.error(404, 'NOT_FOUND', 'This service does not exist');
        }
        if (method === 'GET' && parts.length === 3) {
            return Http.response({
                project_id: project,
                projectName: null,
                description: this.projects[project].description,
                status: this.projects[project].status,
                planCode: 'project.2018',
                access: 'full',
                creationDate: '2025-01-10T09:00:00Z',
                expiration: null,
                manualQuota: false,
                unleash: false,
                orderId: 1,
            });
        }
        const what = parts[3] ?? '';
        const id = parts[4] ?? '';
        const verb = parts[5] ?? null;

        if (what === 'region' && method === 'GET' && id === '') return Http.response(Object.keys(FakeOVHcloud.REGIONS));
        if (what === 'region' && method === 'GET') return has(FakeOVHcloud.REGIONS, id) ? Http.response(FakeOVHcloud.region(id)) : this.notFound();
        if (what === 'flavor' && method === 'GET') return Http.response(FakeOVHcloud.flavors(has(query, 'region') ? strval(query.region) : null));
        if (what === 'image' && method === 'GET') return Http.response(FakeOVHcloud.images(has(query, 'region') ? strval(query.region) : null, strval(query.osType ?? '')));
        if (what === 'sshkey' && method === 'GET') return Http.response(FakeOVHcloud.keys());
        if (what === 'snapshot' && method === 'GET' && id === '') {
            return Http.response(Object.values(this.snapshots).filter((s) => !has(query, 'instanceId') || s.instance === query.instanceId).map(withoutInstance));
        }
        if (what === 'snapshot' && method === 'DELETE') return this.deleteSnapshot(id);
        if (what !== 'instance') return this.notFound();
        if (method === 'GET' && id === '') return Http.response(Object.keys(this.instances).map((i) => this.read(i, false)));
        if (method === 'POST' && id === '') return this.create(body);
        if (!has(this.instances, id)) return this.error(404, 'NOT_FOUND', `The requested object (instanceId = ${id}) does not exist`);
        if (method === 'GET' && verb === null) return Http.response(this.read(id, true));
        if (method === 'DELETE' && verb === null) return this.deleteInstance(id);
        if (method === 'POST' && verb === 'reboot') return this.reboot(id, body);
        if (method === 'POST' && verb === 'stop') return this.power(id, 'SHUTOFF');
        if (method === 'POST' && verb === 'start') return this.power(id, 'ACTIVE');
        if (method === 'POST' && verb === 'resize') return this.resize(id, body);
        if (method === 'POST' && verb === 'snapshot') return this.takeSnapshot(id, body);

        return this.notFound();
    }

    private dedicatedRoute(method: string, parts: string[]): FakeResponse {
        if (method !== 'GET' || (parts[1] ?? null) !== 'server') {
            return this.notFound();
        }
        const name = parts[2] ?? '';
        if (name === '') {
            return Http.response(Object.keys(this.dedicated));
        }
        if (!has(this.dedicated, name)) {
            return this.error(404, 'NOT_FOUND', 'This service does not exist');
        }
        switch (parts.slice(3).join('/')) {
            case '':
                return Http.response(this.dedicated[name].detail);
            case 'specifications/hardware':
                return Http.response(this.dedicated[name].hardware);
            case 'ips':
                return Http.response(this.dedicated[name].ips);
            default:
                return this.notFound();
        }
    }

    private notFound(): FakeResponse {
        return this.error(404, 'NOT_FOUND', 'Got an invalid (or empty) URL');
    }

    private error(status: number, code: string, message: string): FakeResponse {
        return Http.response({ class: 'Client::' + (status >= 500 ? 'ServerError' : 'Forbidden'), message, errorCode: code, httpCode: status + ' Error' }, status);
    }

    /** Reads an instance, letting a change that's under way land after a few reads. */
    private read(id: string, detail: boolean): Params {
        if (has(this.pending, id) && this.pending[id].polls-- <= 0) {
            const apply = this.pending[id].apply;
            delete this.pending[id];
            apply();
        }
        const instance = { ...this.instances[id] };
        if (!detail) {
            return instance;
        }
        const flavor = firstWhere(FakeOVHcloud.flavors(instance.region), 'id', instance.flavorId);

        return { ...instance, flavor, image: null, sshKey: null };
    }

    private later(id: string, apply: () => void): void {
        this.pending[id] = { polls: this.settlePolls, apply };
    }

    private create(body: Params): FakeResponse {
        const region = strval(body.region ?? '');
        const flavor = firstWhere(FakeOVHcloud.flavors(region), 'id', body.flavorId ?? null);
        const image = firstWhere(FakeOVHcloud.images(region, 'linux'), 'id', body.imageId ?? null);
        if (flavor === null) {
            return this.error(400, 'BAD_REQUEST', 'Flavor not found in this region');
        }
        if (image === null) {
            return this.error(400, 'BAD_REQUEST', 'Image not found in this region');
        }
        if (has(body, 'sshKeyId') && firstWhere(FakeOVHcloud.keys(), 'id', body.sshKeyId) === null) {
            return this.error(400, 'BAD_REQUEST', 'SSH key not found');
        }
        if (typeof (body.userData ?? null) !== 'string') {
            return this.error(400, 'BAD_REQUEST', 'Invalid userData');
        }
        const id = FakeOVHcloud.id(900 + this.next++);
        this.instance(id, strval(body.name), null, null, { region, flavor: flavor.name, status: 'BUILD', imageId: image.id, sshKeyId: body.sshKeyId ?? null });
        this.instances[id].ipAddresses = [];
        this.later(id, () => {
            const n = 100 + this.next;
            this.instances[id] = {
                ...this.instances[id],
                status: 'ACTIVE',
                ipAddresses: [
                    { ip: '203.0.113.' + n, type: 'public', version: 4, networkId: 'ext-net', gatewayIp: '203.0.113.1' },
                    { ip: '2001:db8:ab::' + n, type: 'public', version: 6, networkId: 'ext-net', gatewayIp: null },
                ],
            };
        });

        return Http.response(this.instances[id]);
    }

    private resize(id: string, body: Params): FakeResponse {
        const instance = this.instances[id];
        const current = firstWhere(FakeOVHcloud.flavors(instance.region), 'id', instance.flavorId);
        const target = firstWhere(FakeOVHcloud.flavors(instance.region), 'id', body.flavorId ?? null);
        if (target === null || current === null) {
            return this.error(400, 'BAD_REQUEST', 'Flavor not found in this region');
        }
        const flex = String(current.name).endsWith('-flex');
        if (flex !== String(target.name).endsWith('-flex') || (!flex && target.disk < current.disk)) {
            return this.error(400, 'BAD_REQUEST', 'You can only resize to a flavor with a bigger disk');
        }
        this.instances[id].status = 'RESIZE';
        this.later(id, () => {
            this.instances[id] = { ...this.instances[id], flavorId: target.id, planCode: target.name + '.consumption', status: 'ACTIVE' };
        });

        return Http.response(this.instances[id]);
    }

    private reboot(id: string, body: Params): FakeResponse {
        if (!['soft', 'hard'].includes(body.type ?? null)) {
            return this.error(400, 'BAD_REQUEST', 'Invalid reboot type');
        }
        this.instances[id].status = body.type === 'hard' ? 'HARD_REBOOT' : 'REBOOT';
        this.later(id, () => {
            this.instances[id].status = 'ACTIVE';
        });

        return Http.response(null);
    }

    private power(id: string, status: string): FakeResponse {
        this.instances[id].status = status;

        return Http.response(null);
    }

    private deleteInstance(id: string): FakeResponse {
        delete this.instances[id];

        return Http.response(null);
    }

    private takeSnapshot(id: string, body: Params): FakeResponse {
        if (typeof (body.snapshotName ?? null) !== 'string' || body.snapshotName === '') {
            return this.error(400, 'BAD_REQUEST', 'Invalid snapshotName');
        }
        const snapshot = FakeOVHcloud.flavorId('snapshot', String(this.next++));
        this.snapshots[snapshot] = FakeOVHcloud.snapshotOf(snapshot, id, body.snapshotName, 'queued', '2026-11-27T10:00:00Z', strval(this.instances[id].region));

        return Http.response({ snapshotId: snapshot });
    }

    private deleteSnapshot(id: string): FakeResponse {
        if (!has(this.snapshots, id)) {
            return this.error(404, 'NOT_FOUND', `The requested object (imageId = ${id}) does not exist`);
        }
        const image = withoutInstance(this.snapshots[id]);
        delete this.snapshots[id];

        return Http.response(image);
    }

    static snapshotOf(id: string, instance: string, name: string, status = 'active', created = '2026-11-20T09:00:00Z', region = 'GRA11'): Params {
        return {
            id,
            instance,
            name,
            region,
            visibility: 'private',
            type: 'linux',
            minDisk: 50,
            minRam: 0,
            size: status === 'active' ? 2.37 : 0,
            creationDate: created,
            status,
            user: 'ubuntu',
            planCode: 'snapshot.consumption',
            flavorType: null,
            tags: null,
        };
    }

    static region(name: string): Params {
        const [location, country, continent] = FakeOVHcloud.REGIONS[name];

        return {
            name,
            type: 'region',
            status: 'UP',
            continentCode: continent,
            countryCode: country,
            datacenterLocation: location,
            ipCountries: [],
            availabilityZones: [],
            services: [
                { name: 'instance', status: 'UP', endpoint: 'https://compute.' + name.toLowerCase() + '.cloud.ovh.net/' },
                { name: 'storage', status: 'UP', endpoint: '' },
            ],
        };
    }

    static flavors(region: string | null = null): Params[] {
        const flavors: Params[] = [];
        for (const [name, [vcpus, ram, disk, type, regions, , os, outOfStock]] of Object.entries(FakeOVHcloud.FLAVORS)) {
            for (const at of regions) {
                if (region !== null && at !== region) {
                    continue;
                }
                flavors.push({
                    id: FakeOVHcloud.flavorId(at, name),
                    name,
                    region: at,
                    ram,
                    disk,
                    vcpus,
                    type,
                    osType: os,
                    inboundBandwidth: 250,
                    outboundBandwidth: 250,
                    available: !outOfStock.includes(at),
                    quota: 20,
                    planCodes: { monthly: name + '.monthly.postpaid', hourly: name + '.consumption', license: os === 'windows' ? 'windows.license' : null },
                    capabilities: [
                        { name: 'resize', enabled: true },
                        { name: 'snapshot', enabled: true },
                        { name: 'volume', enabled: true },
                        { name: 'failoverip', enabled: true },
                    ],
                });
            }
        }

        return flavors;
    }

    static images(region: string | null, osType: string): Params[] {
        const images: Params[] = [];
        for (const name of [...FakeOVHcloud.IMAGES, 'Windows Server 2022', 'Ubuntu 24.04 baremetal']) {
            const os = name.startsWith('Windows') ? 'windows' : 'linux';
            if (osType !== '' && osType !== os) {
                continue;
            }
            for (const at of Object.keys(FakeOVHcloud.REGIONS)) {
                if (region !== null && at !== region) {
                    continue;
                }
                images.push({
                    id: FakeOVHcloud.imageId(at, name),
                    name: name.endsWith(' baremetal') ? 'Ubuntu 24.04' : name,
                    region: at,
                    visibility: 'public',
                    type: os,
                    minDisk: 0,
                    minRam: 0,
                    size: 0.6,
                    creationDate: '2026-10-01T00:00:00Z',
                    status: 'active',
                    user: 'ubuntu',
                    flavorType: name.endsWith(' baremetal') ? 'bm' : null,
                    tags: null,
                    planCode: null,
                });
            }
        }

        return images;
    }

    static keys(): Params[] {
        return [
            {
                id: 'c2FtQGxhcHRvcA==',
                name: 'sam@laptop',
                publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeLaptopKeyForTestsOnly sam@laptop',
                regions: Object.keys(FakeOVHcloud.REGIONS),
            },
            {
                id: 'Y2ktZGVwbG95',
                name: 'ci-deploy',
                publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeCiKeyForTestsOnly ci@deploy',
                regions: Object.keys(FakeOVHcloud.REGIONS),
            },
        ];
    }

    private catalogue(subsidiary: string): Params {
        const addons: Params[] = [];
        for (const [name, [, , , , , hourly]] of Object.entries(FakeOVHcloud.FLAVORS)) {
            addons.push({
                planCode: name + '.consumption',
                invoiceName: name,
                product: 'publiccloud-instance-' + name,
                pricingType: 'consumption',
                pricings: [
                    {
                        capacities: ['consumption'],
                        mode: 'consumption',
                        phase: 0,
                        commitment: 0,
                        description: 'Price per hour',
                        interval: 1,
                        intervalUnit: 'hour',
                        quantity: { min: 1, max: null },
                        repeat: { min: 1, max: null },
                        price: Math.round(hourly * 100_000_000),
                        tax: 0,
                        type: 'consumption',
                        strategy: 'tiered',
                        mustBeCompleted: false,
                    },
                ],
            });
            addons.push({
                planCode: name + '.monthly.postpaid',
                invoiceName: name,
                product: 'publiccloud-instance-' + name,
                pricingType: 'rental',
                pricings: [
                    {
                        capacities: ['renew'],
                        mode: 'default',
                        phase: 1,
                        commitment: 0,
                        description: 'Monthly',
                        interval: 1,
                        intervalUnit: 'month',
                        quantity: { min: 1, max: null },
                        repeat: { min: 1, max: null },
                        price: Math.round(hourly * 365 * 100_000_000),
                        tax: 0,
                        type: 'rental',
                        strategy: 'tiered',
                        mustBeCompleted: false,
                    },
                ],
            });
        }

        return {
            catalogId: 1,
            locale: { currencyCode: subsidiary === 'US' ? 'USD' : 'EUR', subsidiary, taxRate: 20 },
            plans: [],
            products: [],
            planFamilies: [],
            addons,
        };
    }
}
