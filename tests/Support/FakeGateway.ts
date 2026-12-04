/**
 * A stand-in for serveros-gateway's internal API, so tests never need the Rust gateway.
 * It is what the PHP tests write inline:
 *
 *   config()->set('daemon.commands_enabled', true);
 *   config()->set('daemon.gateway_internal_url', 'http://127.0.0.1:8090');
 *   config()->set('daemon.gateway_secret', 'test-gateway-secret');
 *   Http::fake(['127.0.0.1:8090/*' => Http::response(['queued' => true], 202)]);
 *   ...collect(Http::recorded())->filter(fn ($r) => str_ends_with($r->url(), '/commands'))->map(fn ($r) => json_decode($r->body(), true)['command']['job'])
 *
 * as:
 *
 *   const gateway = FakeGateway.install();          // configures daemon.* and fakes the gateway
 *   ... dispatch a deploy ...
 *   expect(gateway.jobs()[0].type).toBe('deploy');
 *   gateway.controls('reconfigure');                // [{ uid, type: 'reconfigure', mode: 'managed' }]
 *   gateway.offline();                              // the next calls answer 404
 *   gateway.unreachable();                          // the next calls throw ConnectionException('Connection refused')
 *
 * Reads go through Http.recorded(), so they see exactly what the PHP helpers saw.
 */
import { ConnectionException, Http, type FakeValue, type Request } from '@/server/httpClient';
import { setConfig } from '@/server/laravel/config';

export const GATEWAY_URL = 'http://127.0.0.1:8090';
export const GATEWAY_SECRET = 'test-gateway-secret';

export interface GatewayConfig {
    commandsEnabled?: boolean;
    url?: string | null;
    secret?: string | null;
}

/** The three config()->set(...) lines the PHP tests start with. */
export function configureGateway({ commandsEnabled = true, url = GATEWAY_URL, secret = GATEWAY_SECRET }: GatewayConfig = {}): void {
    setConfig({
        'daemon.commands_enabled': commandsEnabled,
        'daemon.gateway_internal_url': url,
        'daemon.gateway_secret': secret,
    });
}

export interface SentCommand {
    uid: string;
    id: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    command: Record<string, any>;
}

export interface SentControl {
    uid: string;
    type: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
}

type Mode = { kind: 'answer'; value: FakeValue } | { kind: 'unreachable'; message: string };

export class FakeGateway {
    /** What /commands answers (PHP tests: Http::response(['queued' => true], 202)). */
    commandsResponse: FakeValue = Http.response({ queued: true }, 202);
    /** What /control answers. */
    controlResponse: FakeValue = Http.response({ queued: true }, 202);
    private mode: Mode | null = null;

    constructor(readonly url: string = GATEWAY_URL) {}

    /** Configure daemon.* and fake `127.0.0.1:8090/*`. */
    static install(options: GatewayConfig & { configure?: boolean } = {}): FakeGateway {
        const fake = new FakeGateway(options.url ?? GATEWAY_URL);
        if (options.configure !== false) configureGateway(options);
        const host = fake.url.replace(/^https?:\/\//, '').replace(/\/+$/, '');
        Http.fake({ [`${host}/*`]: (request: Request) => fake.handle(request) });
        return fake;
    }

    /** Every later call answers 404 (the daemon is offline). */
    offline(): this {
        this.mode = { kind: 'answer', value: Http.response('', 404) };
        return this;
    }

    /** Every later call answers this. */
    respondWith(body: unknown, status: number): this {
        this.mode = { kind: 'answer', value: Http.response(body, status) };
        return this;
    }

    /** Every later call fails to connect (PHP: fn () => throw new ConnectionException('Connection refused')). */
    unreachable(message = 'Connection refused'): this {
        this.mode = { kind: 'unreachable', message };
        return this;
    }

    /** Back to answering normally. */
    online(): this {
        this.mode = null;
        return this;
    }

    handle(request: Request): FakeValue {
        if (this.mode?.kind === 'unreachable') throw new ConnectionException(this.mode.message);
        if (this.mode?.kind === 'answer') return this.mode.value;
        return request.url().endsWith('/commands') ? this.commandsResponse : this.controlResponse;
    }

    /** The requests sent to the gateway, in order. */
    requests(): Request[] {
        return Http.recorded((r) => r.url().startsWith(this.url + '/')).map(([r]) => r);
    }

    /** Every POST .../commands body: `{ uid, id, command }`. */
    commands(): SentCommand[] {
        return this.requests()
            .filter((r) => r.url().endsWith('/commands'))
            .map((r) => {
                const body = JSON.parse(r.body());
                return { uid: uidOf(r.url()), id: body.id, command: body.command };
            });
    }

    /** `command.job` of every command sent (the PHP helpers' sentJobs()/commandsSent()). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    jobs(): Record<string, any>[] {
        return this.commands().map((c) => c.command.job);
    }

    lastCommand(): SentCommand | null {
        const all = this.commands();
        return all.length ? all[all.length - 1] : null;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    lastJob(): Record<string, any> | null {
        return this.lastCommand()?.command.job ?? null;
    }

    /** Every POST .../control: `{ uid, ...control }`, optionally of one type. */
    controls(type: string | null = null): SentControl[] {
        return this.requests()
            .filter((r) => r.url().endsWith('/control'))
            .map((r) => ({ uid: uidOf(r.url()), ...(JSON.parse(r.body()).control ?? {}) }) as SentControl)
            .filter((c) => type === null || c.type === type);
    }

    /** Whether a command was sent (matching the predicate on its job, if given). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sent(predicate: (job: Record<string, any>, command: SentCommand) => boolean = () => true): boolean {
        return this.commands().some((c) => predicate(c.command.job, c));
    }
}

/** `/machines/{uid}/control` -> uid. */
function uidOf(url: string): string {
    const m = /\/machines\/([^/]+)\/(?:control|commands)$/.exec(url);
    return m ? decodeURIComponent(m[1]) : '';
}
