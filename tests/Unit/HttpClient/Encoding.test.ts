/**
 * What the Http client puts on the wire, pinned to what Laravel 13 + Guzzle 8 send
 * (probed in the PHP oracle with Http::fake and Http::recorded).
 */
import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';

afterEach(() => resetHttpFakes());

function last() {
    const pairs = Http.recorded();
    return pairs[pairs.length - 1][0];
}

describe('request encoding', () => {
    test('a POST sends JSON with PHP escaping and Guzzle headers', async () => {
        Http.fake();
        await Http.post('https://x.test/j', { url: 'https://a/b', name: 'Zoë', e: [], f: 1.0, g: 0.1 });
        const r = last();
        expect(r.body()).toBe('{"url":"https:\\/\\/a\\/b","name":"Zo\\u00eb","e":[],"f":1,"g":0.1}');
        expect(r.headers()).toEqual({
            'Content-Length': ['63'],
            'User-Agent': ['GuzzleHttp/8'],
            'Content-Type': ['application/json'],
            Host: ['x.test'],
        });
        expect(r.data()).toEqual({ url: 'https://a/b', name: 'Zoë', e: [], f: 1, g: 0.1 });
        expect(r.isJson()).toBe(true);
    });

    test('a POST without data sends []', async () => {
        Http.fake();
        await Http.post('https://x.test/empty');
        expect(last().body()).toBe('[]');
        expect(last().header('Content-Length')).toEqual(['2']);
    });

    test('an empty DELETE sends no body and no Content-Type', async () => {
        Http.fake();
        await Http.delete('https://x.test/d');
        expect(last().body()).toBe('');
        expect(last().headers()).toEqual({ 'User-Agent': ['GuzzleHttp/8'], Host: ['x.test'] });
    });

    test('GET data becomes the query string and replaces the URL query', async () => {
        Http.fake();
        await Http.get('https://x.test/q?z=9', { a: 'b c', n: null, t: true, f: false, arr: { x: [1, 2] } });
        expect(last().url()).toBe('https://x.test/q?a=b%20c&t=1&f=0&arr%5Bx%5D%5B0%5D=1&arr%5Bx%5D%5B1%5D=2');
        expect(last().data()).toEqual({ a: 'b c', n: null, t: true, f: false, arr: { x: [1, 2] } });
        expect(last().body()).toBe('');
    });

    test('withQueryParameters replaces the URL query; data() falls back to the URL query', async () => {
        Http.fake();
        await Http.withQueryParameters({ k: 'v' }).get('https://x.test/wq?old=1');
        expect(last().url()).toBe('https://x.test/wq?k=v');
        expect(last().data()).toEqual({ old: '1' });
    });

    test('asForm sends RFC 1738 form data', async () => {
        Http.fake();
        await Http.asForm().post('https://x.test/f', { a: 'b c', arr: [1, 2] });
        expect(last().body()).toBe('a=b+c&arr%5B0%5D=1&arr%5B1%5D=2');
        expect(last().header('Content-Type')).toEqual(['application/x-www-form-urlencoded']);
        expect(last().isForm()).toBe(true);
        expect(last().data()).toEqual({ a: 'b c', arr: [1, 2] });
    });

    test('attach sends multipart with data first, then files', async () => {
        Http.fake();
        await Http.attach('file', 'abc', 'a.txt').post('https://x.test/up', { a: 'b' });
        const r = last();
        const type = r.header('Content-Type')[0];
        const boundary = /^multipart\/form-data; boundary=([0-9a-f]{40})$/.exec(type)?.[1];
        expect(boundary).toBeDefined();
        expect(r.body()).toBe(
            `--${boundary}\r\nContent-Disposition: form-data; name="a"\r\n\r\nb\r\n` +
                `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nabc\r\n` +
                `--${boundary}--\r\n`,
        );
        expect(r.header('Content-Length')).toEqual([String(Buffer.byteLength(r.body()))]);
        expect(r.hasFile('file', 'abc', 'a.txt')).toBe(true);
        expect(r.data()).toEqual([{ name: 'a', contents: 'b' }, { name: 'file', contents: 'abc', headers: {}, filename: 'a.txt' }]);
    });

    test('withBody sends the raw body with its content type', async () => {
        Http.fake();
        await Http.withBody('raw', 'text/plain').put('https://x.test/raw');
        expect(last().body()).toBe('raw');
        expect(last().header('Content-Type')).toEqual(['text/plain']);
        expect(last().data()).toEqual([]);
    });

    test('headers merge like Laravel: repeated withHeaders adds values, withToken replaces, basic auth comes last', async () => {
        Http.fake();
        await Http.withHeaders({ 'Content-Type': 'text/foo', 'X-A': 'one' }).acceptJson().withToken('tok').get('https://x.test/g');
        expect(last().headers()).toEqual({
            'User-Agent': ['GuzzleHttp/8'],
            'Content-Type': ['text/foo'],
            'X-A': ['one'],
            Accept: ['application/json'],
            Authorization: ['Bearer tok'],
            Host: ['x.test'],
        });
        await Http.withHeaders({ 'X-A': 'one' }).withHeaders({ 'X-A': 'two' }).withBasicAuth('u', 'p').post('https://X.TEST:443/p/../a b?x=1 2', { k: 1 });
        expect(last().url()).toBe('https://x.test/p/../a%20b?x=1%202');
        expect(last().header('X-A')).toEqual(['one', 'two']);
        expect(last().header('authorization')).toEqual(['Basic dTpw']);
        expect(last().hasHeader('X-A', 'two')).toBe(true);
        expect(last().hasHeader('X-A', ['one', 'three'])).toBe(false);
    });

    test('asJson sets Content-Type even on a GET, and baseUrl joins paths', async () => {
        Http.fake();
        await Http.baseUrl('https://api.example.com/v1/').asJson().get('servers', { page: 2 });
        expect(last().url()).toBe('https://api.example.com/v1/servers?page=2');
        expect(last().header('Content-Type')).toEqual(['application/json']);
    });

    test('withUrlParameters expands URI templates', async () => {
        Http.fake();
        await Http.withUrlParameters({ endpoint: 'https://laravel.com', page: 'docs', topic: 'a b' }).get('{+endpoint}/{page}/{topic}');
        expect(last().url()).toBe('https://laravel.com/docs/a%20b');
    });
});
