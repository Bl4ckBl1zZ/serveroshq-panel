import { describe, expect, it } from 'vitest';
import { setConfig } from '@/server/laravel/config';
import { Cookie, decryptCookieValue, encryptCookieValue } from '@/server/http/cookies';
import { serializeCookie } from '@/server/http/kernel';
import { Browser, bodyJson, fixture, webRoute } from './support';

interface CookieFixture {
    app_key: string;
    laravel: Record<string, { name: string; value: string; plain?: string }>;
    node_decrypted_by_laravel: Record<string, { name: string; value: string; laravel_plain: string }>;
}
const nodeValues = fixture<Record<string, { name: string; plain: string; value: string }>>('node-values.json');
const f = fixture<CookieFixture>('laravel-cookies.json');

describe('cookies', () => {
    it('decrypts cookies Laravel encrypted (EncryptCookies + CookieValuePrefix)', () => {
        for (const key of ['session', 'xsrf', 'remember']) {
            const c = f.laravel[key];
            expect(decryptCookieValue(c.name, c.value)).toBe(c.plain);
        }
    });

    it('rejects a value encrypted for another cookie name', () => {
        expect(decryptCookieValue(f.laravel.wrong_name.name, f.laravel.wrong_name.value)).toBeNull();
        expect(decryptCookieValue('serveros-session', 'not-a-payload')).toBeNull();
    });

    it('makes values Laravel decrypts (checked by the PHP oracle)', () => {
        for (const [key, c] of Object.entries(f.node_decrypted_by_laravel)) {
            expect(c.value).toBe(nodeValues[key].value);
            expect(c.laravel_plain).toBe(nodeValues[key].plain);
            expect(decryptCookieValue(c.name, c.value)).toBe(c.laravel_plain);
        }
        const fresh = encryptCookieValue('serveros-session', 'abc');
        expect(decryptCookieValue('serveros-session', fresh)).toBe('abc');
    });

    it('still reads cookies encrypted with a previous APP_KEY', () => {
        const old = encryptCookieValue('serveros-session', 'old-value');
        setConfig({ 'app.key': 'base64:' + Buffer.alloc(32, 7).toString('base64'), 'app.previous_keys': [f.app_key] });
        expect(decryptCookieValue('serveros-session', old)).toBe('old-value');
    });

    it('decrypts request cookies, drops invalid ones and leaves the unencrypted list alone', async () => {
        webRoute('GET', 't/cookies', (req) => req.cookies);
        const res = await new Browser().get('/t/cookies', {
            cookies: {
                remember_web_x: 'garbage',
                appearance: 'dark',
                sidebar_state: 'false',
                locale: 'de',
                workspace: 'acme',
                'XSRF-TOKEN': f.laravel.xsrf.value,
            },
        });
        const cookies = await bodyJson<Record<string, string>>(res);
        expect(cookies).toMatchObject({ appearance: 'dark', sidebar_state: 'false', locale: 'de', workspace: 'acme', 'XSRF-TOKEN': f.laravel.xsrf.plain });
        expect(cookies).not.toHaveProperty('remember_web_x');
    });

    it('queues cookies with the Cookie facade and encrypts them on the way out', async () => {
        webRoute('GET', 't/queue', () => {
            Cookie.queue('flavour', 'mint', 60);
            Cookie.queue('appearance', 'dark', 60);
            Cookie.queue(Cookie.forget('gone'));
            return 'ok';
        });
        const res = await new Browser().get('/t/queue');
        const flavour = res.cookies.find((c) => c.name === 'flavour')!;
        expect(flavour.value).not.toBe('mint');
        expect(decryptCookieValue('flavour', flavour.value)).toBe('mint');
        expect(res.cookies.find((c) => c.name === 'appearance')!.value).toBe('dark');
        expect(res.cookies.find((c) => c.name === 'gone')!.minutes).toBeLessThan(0);
    });

    it('serialises Set-Cookie like Symfony (rawurlencoded value, lowercase attributes)', () => {
        const header = serializeCookie({ name: 'a', value: 'x+y/z=', minutes: 0, path: '/', httpOnly: false, sameSite: 'lax' });
        expect(header).toBe('a=x%2By%2Fz%3D; path=/; samesite=lax');
    });
});
