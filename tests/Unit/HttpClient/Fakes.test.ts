/**
 * Http::fake and its assertions, with Laravel's semantics (checked against the PHP
 * oracle where the behaviour is subtle: stubs accumulate, the first answer wins, every
 * redirect hop is recorded, failed connections record a null response).
 */
import { AssertionError } from 'node:assert';
import { afterEach, describe, expect, test } from 'vitest';
import {
    ConnectionException,
    Factory,
    Http,
    OutOfBoundsException,
    RequestException,
    type Request,
    Response,
    StrayRequestException,
    resetHttpFakes,
    strIs,
} from '@/server/httpClient';
import { app } from '@/server/laravel/container';

afterEach(() => {
    resetHttpFakes();
    app.forgetInstance('sleep');
    RequestException.truncate();
});

describe('Http.fake', () => {
    test('with no argument every request gets an empty 200', async () => {
        Http.fake();
        const response = await Http.get('https://anything.test/x');
        expect(response.status()).toBe(200);
        expect(response.body()).toBe('');
        expect(response.ok()).toBe(true);
    });

    test('URL patterns match the whole URL with the scheme optional; the first registered match wins', async () => {
        Http.fake({
            'api.github.com/user': Http.response({ login: 'ada' }),
            'api.github.com/*': Http.response({ any: true }, 201, { 'X-RateLimit-Remaining': '10' }),
            '*': Http.response('fallback', 500),
        });
        expect((await Http.get('https://api.github.com/user')).json()).toEqual({ login: 'ada' });
        const other = await Http.get('https://api.github.com/repos/a/b');
        expect(other.status()).toBe(201);
        expect(other.header('x-ratelimit-remaining')).toBe('10');
        expect(other.header('Content-Type')).toBe('application/json');
        expect((await Http.get('http://elsewhere.test/')).body()).toBe('fallback');
    });

    test('strings, status codes and arrays are responses too', async () => {
        Http.fake({ 'a.test/*': 'plain', 'b.test/*': 404, 'c.test/*': { list: [1, 2] } });
        expect((await Http.get('https://a.test/x')).body()).toBe('plain');
        expect((await Http.get('https://b.test/x')).notFound()).toBe(true);
        expect((await Http.get('https://c.test/x')).json('list.1')).toBe(2);
        Http.fake({ 'd.test/*': 700 });
        await expect(Http.get('https://d.test/')).rejects.toThrow('HTTP status code must be between 100 and 599.');
    });

    test('later fake() calls add stubs after the earlier ones, and clear what was recorded', async () => {
        Http.fake({ 'x.test/*': Http.response('first') });
        await Http.get('https://x.test/1');
        Http.fake({ 'x.test/*': Http.response('second'), 'y.test/*': Http.response('y') });
        expect(Http.recorded()).toHaveLength(0);
        expect((await Http.get('https://x.test/1')).body()).toBe('first');
        expect((await Http.get('https://y.test/1')).body()).toBe('y');
    });

    test('a callback gets the request and the options; returning nothing falls through', async () => {
        const seen: string[] = [];
        Http.fake((request, options) => {
            seen.push(`${request.method()} ${request.url()} timeout=${options.timeout}`);
            return request.url().includes('mine') ? Http.response({ mine: true }) : undefined;
        });
        Http.fake({ '*': Http.response('rest') });
        expect((await Http.timeout(7).get('https://x.test/mine')).json('mine')).toBe(true);
        expect((await Http.get('https://x.test/other')).body()).toBe('rest');
        expect(seen).toEqual(['GET https://x.test/mine timeout=7', 'GET https://x.test/other timeout=30']);
    });

    test('a callback returning an array or a function is unwrapped', async () => {
        Http.fake({ 'a.test/*': () => ({ from: 'array' }), 'b.test/*': () => () => Http.response('nested') });
        expect((await Http.get('https://a.test/')).json()).toEqual({ from: 'array' });
        expect((await Http.get('https://b.test/')).body()).toBe('nested');
    });

    test('every matching stub is evaluated, as Laravel maps them all before taking the first', async () => {
        let calls = 0;
        Http.fake({ 'x.test/*': Http.response('first'), '*': () => (calls++, Http.response('second')) });
        expect((await Http.get('https://x.test/')).body()).toBe('first');
        expect(calls).toBe(1);
    });

    test('exceptions thrown by a fake reach the caller unchanged and are not recorded', async () => {
        Http.fake({ '127.0.0.1:8090/*': () => { throw new ConnectionException('Connection refused'); } });
        await expect(Http.post('http://127.0.0.1:8090/machines/x/control')).rejects.toThrow(new ConnectionException('Connection refused'));
        expect(Http.recorded()).toHaveLength(0);
    });

    test('failedConnection() fails like curl, and records the request with no response', async () => {
        Http.fake({ 'x.test/conn': Http.failedConnection(), 'y.test/*': (r: Request) => Http.failedConnection('cURL error 60: SSL certificate problem: self-signed certificate')(r) });
        const error = await Http.get('https://x.test/conn').catch((e) => e);
        expect(error).toBeInstanceOf(ConnectionException);
        expect(error.message).toBe('cURL error 6: Could not resolve host: x.test (see https://curl.haxx.se/libcurl/c/libcurl-errors.html) for https://x.test/conn.');
        await expect(Http.get('https://y.test/')).rejects.toThrow('cURL error 60: SSL certificate problem: self-signed certificate');
        const recorded = Http.recorded();
        expect(recorded).toHaveLength(2);
        expect(recorded[0][1]).toBeNull();
    });

    test('redirects are followed through the fakes and every hop is recorded', async () => {
        Http.fake({ 'x.test/redir': Http.response('', 302, { Location: 'https://x.test/target' }), 'x.test/*': Http.response({ ok: true }) });
        const response = await Http.post('https://x.test/redir', { a: 1 });
        expect(response.status()).toBe(200);
        expect(response.effectiveUri()).toBe('https://x.test/target');
        expect(Http.recorded().map(([r, res]) => `${r.method()} ${r.url()} ${res?.status()}`)).toEqual(['POST https://x.test/redir 302', 'GET https://x.test/target 200']);
        expect(Http.recorded()[1][0].hasHeader('Content-Type')).toBe(false);
        const stopped = await Http.withoutRedirecting().get('https://x.test/redir');
        expect(stopped.status()).toBe(302);
        expect(stopped.redirect()).toBe(true);
    });

    test('too many redirects is a ConnectionException', async () => {
        Http.fake({ 'loop.test/*': Http.response('', 302, { Location: 'https://loop.test/again' }) });
        await expect(Http.maxRedirects(2).get('https://loop.test/')).rejects.toThrow(new ConnectionException('Will not follow more than 2 redirects'));
    });
});

describe('sequences', () => {
    test('push, pushStatus, pushResponse, pushFailedConnection, then OutOfBounds', async () => {
        const sequence = Http.sequence().push('a').pushStatus(404).pushResponse(Http.response({ b: 1 }, 201)).pushFailedConnection('gone');
        Http.fake({ 'z.test/*': sequence });
        expect((await Http.get('https://z.test/1')).body()).toBe('a');
        expect((await Http.get('https://z.test/1')).status()).toBe(404);
        expect((await Http.get('https://z.test/1')).json()).toEqual({ b: 1 });
        await expect(Http.get('https://z.test/1')).rejects.toThrow(new ConnectionException('gone'));
        expect(sequence.isEmpty()).toBe(true);
        const error = await Http.get('https://z.test/1').catch((e) => e);
        expect(error).toBeInstanceOf(OutOfBoundsException);
        expect(error.message).toBe('A request was made, but the response sequence is empty.');
    });

    test('whenEmpty and dontFailWhenEmpty', async () => {
        Http.fake({ 'a.test/*': Http.sequence().push('one').whenEmpty(Http.response('empty', 204)), 'b.test/*': Http.sequence().dontFailWhenEmpty() });
        expect((await Http.get('https://a.test/')).body()).toBe('one');
        expect((await Http.get('https://a.test/')).status()).toBe(204);
        expect((await Http.get('https://b.test/')).status()).toBe(200);
    });

    test('fakeSequence and assertSequencesAreEmpty', async () => {
        Http.fakeSequence('seq.test/*').push('x').push('y');
        await Http.get('https://seq.test/');
        expect(() => Http.assertSequencesAreEmpty()).toThrow('Not all response sequences are empty.');
        await Http.get('https://seq.test/');
        Http.assertSequencesAreEmpty();
    });
});

describe('stray requests', () => {
    test('preventStrayRequests throws for an unfaked URL with Laravel\'s message', async () => {
        Http.preventStrayRequests();
        Http.fake({ 'ok.test/*': Http.response('ok') });
        expect((await Http.get('https://ok.test/')).body()).toBe('ok');
        const error = await Http.get('https://y.test/a?b=1').catch((e) => e);
        expect(error).toBeInstanceOf(StrayRequestException);
        expect(error.message).toBe('Attempted request to [https://y.test/a?b=1] without a matching fake.');
    });

    test('allowStrayRequests lets listed URLs through', async () => {
        Http.preventStrayRequests();
        Http.allowStrayRequests(['http://127.0.0.1:1/*']);
        const error = await Http.connectTimeout(1).get('http://127.0.0.1:1/x').catch((e) => e);
        expect(error).toBeInstanceOf(ConnectionException);
        expect(error.message).toMatch(/^cURL error 7: Failed to connect to 127\.0\.0\.1 port 1 after \d+ ms: Couldn't connect to server/);
    });

    test('Http.swap(new Factory()) forgets every fake, recording and guard', async () => {
        Http.preventStrayRequests();
        Http.fake({ '*': Http.response('old') });
        Http.swap(new Factory());
        Http.fake({ 'new.test/*': Http.response('new') });
        expect((await Http.get('https://new.test/')).body()).toBe('new');
        expect(Http.recorded()).toHaveLength(1);
    });
});

describe('assertions', () => {
    test('assertSent, assertNotSent, assertSentCount, assertNothingSent, assertSentInOrder', async () => {
        Http.fake();
        Http.assertNothingSent();
        await Http.withToken('t').post('https://api.test/a', { name: 'x' });
        await Http.get('https://api.test/b');
        Http.assertSent((r) => r.url() === 'https://api.test/a' && r.data().name === 'x' && r.hasHeader('Authorization', 'Bearer t'));
        Http.assertSent((r, response) => response?.status() === 200 && r.method() === 'GET');
        Http.assertNotSent((r) => r.url().includes('/c'));
        Http.assertSentCount(2);
        Http.assertSentInOrder(['https://api.test/a', (r) => r.method() === 'GET']);
        expect(() => Http.assertSent((r) => r.url().includes('/c'))).toThrow(new AssertionError({ message: 'An expected request was not recorded.' }));
        expect(() => Http.assertNotSent(() => true)).toThrow('Unexpected request was recorded.');
        expect(() => Http.assertNothingSent()).toThrow('Requests were recorded.');
        expect(() => Http.assertSentCount(3)).toThrow(AssertionError);
        expect(() => Http.assertSentInOrder(['https://api.test/b', 'https://api.test/a'])).toThrow('An expected request (#1) was not recorded.');
    });

    test('recorded() returns [request, response] pairs, filtered by a callback', async () => {
        Http.fake({ '*': Http.response({ queued: true }, 202) });
        await Http.post('http://127.0.0.1:8090/machines/u1/commands', { id: 'j', command: { job: { type: 'deploy' } } });
        await Http.post('http://127.0.0.1:8090/machines/u1/control', { control: { type: 'reconfigure' } });
        const commands = Http.recorded((r) => r.url().endsWith('/commands'));
        expect(commands).toHaveLength(1);
        const [request, response] = commands[0];
        expect(request.data().command.job.type).toBe('deploy');
        expect(request.get('command.job.type')).toBe('deploy');
        expect(JSON.parse(request.body()).id).toBe('j');
        expect(response).toBeInstanceOf(Response);
        expect(response?.accepted()).toBe(true);
    });
});

describe('responses and throw', () => {
    test('throw() raises RequestException with Laravel\'s truncated message', async () => {
        Http.fake({ 'x.test/fail': Http.response({ error: 'x'.repeat(200) }, 500) });
        const error = await Http.get('https://x.test/fail').then((r) => r.throw()).catch((e) => e);
        expect(error).toBeInstanceOf(RequestException);
        expect(error.message).toBe(`HTTP request returned status code 500:\n{"error":"${'x'.repeat(110)} (truncated...)\n`);
        expect(error.code).toBe(500);
        expect(error.response.status()).toBe(500);
    });

    test('a pending throw() raises on a failed response; throwIf/throwUnless decide', async () => {
        Http.fake({ 'x.test/*': Http.response('nope', 422) });
        await expect(Http.throw().get('https://x.test/')).rejects.toThrow('HTTP request returned status code 422:\nnope\n');
        await expect(Http.throwIf(false).get('https://x.test/')).resolves.toBeInstanceOf(Response);
        await expect(Http.throwUnless(false).get('https://x.test/')).rejects.toBeInstanceOf(RequestException);
        await expect(Http.throwIf((r) => r.status() === 500).get('https://x.test/')).resolves.toBeInstanceOf(Response);
    });

    test('json() with dot paths and defaults, collect(), object(), status helpers', async () => {
        Http.fake({ '*': Http.response({ data: [{ id: 1 }, { id: 2 }], meta: { total: 2 } }, 201) });
        const r = await Http.get('https://x.test/');
        expect(r.json('data.1.id')).toBe(2);
        expect(r.json('data.*.id')).toEqual([1, 2]);
        expect(r.json('missing', 'dflt')).toBe('dflt');
        expect(r.collect('data')).toEqual([{ id: 1 }, { id: 2 }]);
        expect(r.object().meta.total).toBe(2);
        expect([r.successful(), r.created(), r.failed(), r.clientError(), r.serverError()]).toEqual([true, true, false, false, false]);
        expect(r.headers()).toEqual({ 'Content-Type': ['application/json'] });
    });

    test('a body that is not JSON gives null', async () => {
        Http.fake({ '*': Http.response('<html>') });
        expect((await Http.get('https://x.test/')).json()).toBeNull();
    });
});

describe('retry', () => {
    test('retries failed responses, then throws the last RequestException', async () => {
        const sleeps: number[] = [];
        app.instance('sleep', { usleep: (us: number) => void sleeps.push(us) });
        Http.fake({ '*': Http.sequence().pushStatus(500).pushStatus(502).pushStatus(503) });
        const error = await Http.retry(3, 100).get('https://x.test/').catch((e) => e);
        expect(error).toBeInstanceOf(RequestException);
        expect(error.response.status()).toBe(503);
        expect(sleeps).toEqual([100000, 100000]);
        Http.assertSentCount(3);
    });

    test('stops retrying once it succeeds; backoff arrays and closures pick the delay', async () => {
        const sleeps: number[] = [];
        app.instance('sleep', { usleep: (us: number) => void sleeps.push(us / 1000) });
        Http.fake({ 'a.test/*': Http.sequence().pushStatus(500).pushStatus(500).push('ok'), 'b.test/*': Http.sequence().pushStatus(500).push('ok') });
        expect((await Http.retry([10, 20]).get('https://a.test/')).body()).toBe('ok');
        expect((await Http.retry(2, (attempt) => attempt * 7).get('https://b.test/')).body()).toBe('ok');
        expect(sleeps).toEqual([10, 20, 7]);
    });

    test('when() decides, gets the exception and the method; throw: false returns the failed response', async () => {
        const seen: string[] = [];
        Http.fake({ '*': Http.sequence().pushStatus(500).pushStatus(400) });
        const response = await Http.retry(3, 0, (e, _req, method) => {
            seen.push(`${(e as RequestException).response.status()} ${method}`);
            return (e as RequestException).response.status() >= 500;
        }, false).post('https://x.test/');
        expect(response.status()).toBe(400);
        expect(seen).toEqual(['500 POST', '400 POST']);
        Http.assertSentCount(2);
    });

    test('connection failures are retried too', async () => {
        Http.fake({ '*': Http.sequence().pushFailedConnection('down').push('up') });
        expect((await Http.retry(2).get('https://x.test/')).body()).toBe('up');
        expect(Http.recorded().map(([, r]) => r?.status() ?? null)).toEqual([null, 200]);
    });

    test('without retry() a failed response is returned, not thrown', async () => {
        Http.fake({ '*': Http.response('', 500) });
        expect((await Http.get('https://x.test/')).serverError()).toBe(true);
    });
});

describe('middleware, beforeSending, pool, options', () => {
    test('request middleware runs before the fakes see the request; response middleware after the recorder', async () => {
        Http.fake((r) => Http.response({ auth: r.header('X-Signed')[0] }));
        const response = await Http.withRequestMiddleware((r) => r.withHeader('X-Signed', 'sig'))
            .withResponseMiddleware((r) => new Response({ status: 299, headers: [], body: r.body() }))
            .get('https://x.test/');
        expect(response.status()).toBe(299);
        expect(response.json('auth')).toBe('sig');
        expect(Http.recorded()[0][0].header('X-Signed')).toEqual(['sig']);
        expect(Http.recorded()[0][1]?.status()).toBe(200);
    });

    test('withOptions reaches the stubs merged (curl resolve pins, verify, stream_context)', async () => {
        let seen: Record<string, unknown> = {};
        Http.fake((_r, options) => ((seen = options), Http.response('')));
        await Http.withOptions({ allow_redirects: false, verify: false, curl: { 10203: ['x.test:443:10.0.0.1'] }, stream_context: { ssl: { peer_fingerprint: { sha256: 'ab' } } } }).get('https://x.test/');
        expect(seen).toMatchObject({ allow_redirects: false, verify: false, curl: { 10203: ['x.test:443:10.0.0.1'] }, stream_context: { ssl: { peer_fingerprint: { sha256: 'ab' } } }, connect_timeout: 10, timeout: 30 });
    });

    test('pool runs requests together and keys the results; failures come back as exceptions', async () => {
        Http.fake({ 'a.test/*': Http.response('a'), 'b.test/*': Http.failedConnection('b down'), '*': Http.response('other') });
        const results = await Http.pool((pool) => [pool.as('first').get('https://a.test/'), pool.as('second').get('https://b.test/'), pool.get('https://c.test/')]);
        expect(Object.keys(results).sort()).toEqual(['0', 'first', 'second']);
        expect((results.first as Response).body()).toBe('a');
        expect(results.second).toBeInstanceOf(ConnectionException);
        expect((results[0] as Response).body()).toBe('other');
    });

    test('beforeSending sees the request and can replace it', async () => {
        Http.fake();
        await Http.beforeSending((r) => r.withHeader('X-Before', '1')).get('https://x.test/');
        expect(Http.recorded()[0][0].header('X-Before')).toEqual(['1']);
    });
});

describe('strIs (Str::is)', () => {
    test.each([
        ['*api.github.com/*', 'https://api.github.com/user', true],
        ['*127.0.0.1:8090/*', 'http://127.0.0.1:8090/machines/x/control', true],
        ['*api.github.com/user', 'https://api.github.com/user?x=1', false],
        ['*.environment.api.powerplatform.com*', 'https://fake-env.01.environment.api.powerplatform.com:443/x', true],
        ['library/*', 'library/a/b', true],
        ['a.b', 'axb', false],
    ])('%s matches %s: %s', (pattern, value, expected) => {
        expect(strIs(pattern, value)).toBe(expected);
    });
});
