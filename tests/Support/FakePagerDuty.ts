/**
 * Mirrors tests/Support/FakePagerDuty.php.
 *
 * A stand-in for PagerDuty's Events API v2: it keeps which dedup keys are
 * triggered, records every event and can fail the next ones.
 *
 *   const pagerDuty = FakePagerDuty.install();
 *   pagerDuty.failNext(500, [], 2);
 *   expect(pagerDuty.sent()).toEqual(['trigger serveros:1:monitor:2']);
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function isEmpty(value: unknown): boolean {
    if (Array.isArray(value)) return value.length === 0;
    return value !== null && typeof value === 'object' && Object.keys(value).length === 0;
}

/** PHP `(array) $value`. */
function toArray(value: unknown): Json {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

function toStr(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

export class FakePagerDuty {
    static readonly KEY = 'R0UT1NGKEY0123456789ABCDEFGHIJKL';

    events: Json[] = [];

    /** triggered alerts by dedup key */
    open: Record<string, Json> = {};

    private failures: { status: number; body: Json }[] = [];

    static install(strict = true): FakePagerDuty {
        const fake = new FakePagerDuty();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'events.pagerduty.com/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    failNext(status: number, body: Json = [], times = 1): this {
        for (let i = 0; i < times; i++) {
            this.failures.push({ status, body });
        }

        return this;
    }

    /** Like "trigger serveros:1:monitor:2". */
    sent(): string[] {
        return this.events.map((e) => toStr(e.event_action) + ' ' + toStr(e.dedup_key));
    }

    handle(request: Request): FakeResponse {
        const body = toArray(request.data());
        this.events.push(body);

        const failure = this.failures.shift();
        if (failure !== undefined) {
            return Http.response(isEmpty(failure.body) ? { status: 'error', message: 'Internal error' } : failure.body, failure.status);
        }
        if ((body.routing_key ?? null) !== FakePagerDuty.KEY) {
            return Http.response({ status: 'invalid event', message: 'Event object is invalid', errors: ['Invalid routing key'] }, 400);
        }
        const dedup = toStr(body.dedup_key ?? 'generated');
        switch (body.event_action ?? null) {
            case 'trigger':
                this.open[dedup] = body;
                break;
            case 'resolve':
                this.resolve(dedup);
                break;
            default:
                break;
        }

        return Http.response({ status: 'success', message: 'Event processed', dedup_key: dedup }, 202);
    }

    private resolve(dedup: string): void {
        delete this.open[dedup];
    }
}
