/**
 * tests/Feature/LocaleTest.php
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { config } from '@/server/laravel/config';
import { langPath } from '@/server/laravel/translator';
import { LOCALE_COOKIE } from '@/server/http/middleware/app/SetLocale';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { User } from '@/server/models/User';
import { actingAs, get, pestTest, post, withCredentials, withUnencryptedCookie } from '@tests/harness';

test('the browser’s language is used, if ServerOS speaks it', async () => {
    (await get('/login', { 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8' })).assertInertia((page) => page.where('locale', 'de').where('locales.es', 'Español'));

    (await get('/login', { 'Accept-Language': 'fr-FR,fr;q=0.9' })).assertInertia((page) => page.where('locale', 'en'));
});

test('a regional language comes before a later one', async () => {
    (await get('/login', { 'Accept-Language': 'de-DE,en;q=0.9' })).assertInertia((page) => page.where('locale', 'de'));
});

test('choosing a language beats the browser’s, and is kept on the account', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).post('/locale', { locale: 'es' }, { 'Accept-Language': 'de' })).assertRedirect().assertCookie(LOCALE_COOKIE, 'es', false);
    expect((await user.fresh())?.locale).toBe('es');

    const workspace = await WorkspaceFactory.new().for(user, 'owner').create();
    (await actingAs((await user.fresh())!).get(`${workspace.url()}/`, { 'Accept-Language': 'de' })).assertInertia((page) => page.where('locale', 'es'));
});

test('a visitor’s choice is kept in a cookie', async () => {
    (await withUnencryptedCookie(LOCALE_COOKIE, 'de').get('/login', { 'Accept-Language': 'es' })).assertInertia((page) => page.where('locale', 'de'));
});

test('only languages ServerOS speaks can be chosen', async () => {
    (await post('/locale', { locale: 'xx' })).assertSessionHasErrors('locale');
});

test('the server’s own messages come in the chosen language', async () => {
    (await withCredentials().withUnencryptedCookie(LOCALE_COOKIE, 'es').postJson('/locale', { locale: '' })).assertJsonPath('errors.locale.0', (message: string) =>
        message.includes('obligatorio'),
    );
});

test('Hindi is offered, and its messages come in Hindi', async () => {
    (await get('/login', { 'Accept-Language': 'hi-IN,hi;q=0.9,en;q=0.8' })).assertInertia((page) => page.where('locale', 'hi').where('locales.hi', 'हिन्दी'));

    (await withCredentials().withUnencryptedCookie(LOCALE_COOKIE, 'hi').postJson('/locale', { locale: '' })).assertJsonPath('errors.locale.0', (message: string) =>
        message.includes('आवश्यक'),
    );
});

test('Korean is offered, and its messages come in Korean', async () => {
    (await get('/login', { 'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8' })).assertInertia((page) => page.where('locale', 'ko').where('locales.ko', '한국어'));

    (await withCredentials().withUnencryptedCookie(LOCALE_COOKIE, 'ko').postJson('/locale', { locale: '' })).assertJsonPath('errors.locale.0', (message: string) =>
        message.includes('필수'),
    );
});

test('no translation has text damaged in its encoding', () => {
    for (const name of fs.readdirSync(langPath()).filter((file) => file.endsWith('.json'))) {
        const bytes = fs.readFileSync(path.join(langPath(), name));
        let text = '';
        expect(() => {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        }, `${name} isn’t valid UTF-8`).not.toThrow();
        // What's left where a character was cut in half, and a curly quote read as Latin-1.
        expect(text.includes('\u{FFFD}'), `${name} has a replacement character (U+FFFD)`).toBe(false);
        expect(text.includes('â€'), `${name} has a curly quote read as Latin-1`).toBe(false);
    }
});

test('every language has the same strings as the others', () => {
    const keys = (code: string) => Object.keys(JSON.parse(fs.readFileSync(path.join(langPath(), `${code}.json`), 'utf8')) as Record<string, string>).sort();
    const spanish = keys('es');

    for (const code of Object.keys(config<Record<string, string>>('app.locales'))) {
        if (code !== 'en') {
            expect(keys(code)).toEqual(spanish);
        }
    }
});

test('Simplified Chinese is offered, and browser Chinese maps to zh-CN', async () => {
    (await get('/login', { 'Accept-Language': 'zh-CN,zh-Hans;q=0.9,zh;q=0.8,en;q=0.7' })).assertInertia((page) => page.where('locale', 'zh-CN').where('locales.zh-CN', '简体中文'));

    (await get('/login', { 'Accept-Language': 'zh-Hans-CN,zh;q=0.9' })).assertInertia((page) => page.where('locale', 'zh-CN'));

    const user = await UserFactory.new().create();
    (await actingAs(user).post('/locale', { locale: 'zh-CN' })).assertRedirect().assertCookie(LOCALE_COOKIE, 'zh-CN', false);
    expect((await user.fresh())?.locale).toBe('zh-CN');

    (await withCredentials().withUnencryptedCookie(LOCALE_COOKIE, 'zh-CN').postJson('/locale', { locale: '' })).assertJsonPath('errors.locale.0', (message: string) =>
        message.includes('不能为空'),
    );
});

pestTest('Traditional Chinese is not read as Simplified', [['zh-TW'], ['zh-HK'], ['zh-Hant']], async (tag: string) => {
    (await get('/login', { 'Accept-Language': tag })).assertInertia((page) => page.where('locale', 'en'));
});

test('signing in takes the language picked while signed out', async () => {
    const user = await UserFactory.new().create({ locale: 'en' });

    await withUnencryptedCookie('locale', 'de').post('/login', { email: user.email, password: 'password' });

    expect((await User.query().find(user.id))?.locale).toBe('de');
});
