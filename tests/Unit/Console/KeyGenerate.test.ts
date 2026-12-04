/**
 * key:generate (console/framework.ts): `npm run setup` and the self-hosted entrypoint use it
 * to write APP_KEY the way Laravel does, so an existing install's key format is kept.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { setConfig } from '@/server/laravel/config';
import { Encrypter } from '@/server/laravel/encrypter';

let dir: string;
const saved = { base: process.env.APP_BASE_PATH, key: process.env.APP_KEY };

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-generate-'));
    process.env.APP_BASE_PATH = dir;
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [name, value] of [['APP_BASE_PATH', saved.base], ['APP_KEY', saved.key]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

it('--show prints a Laravel-style key and writes nothing', async () => {
    fs.writeFileSync(path.join(dir, '.env'), 'APP_KEY=\n');
    const { output } = await artisan('key:generate', { '--show': true }).assertSuccessful();
    const key = output.trim();
    expect(key).toMatch(/^base64:[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(key.slice(7), 'base64')).toHaveLength(32);
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toBe('APP_KEY=\n');
});

it('writes the key into APP_KEY of the .env and leaves the other lines alone', async () => {
    fs.writeFileSync(path.join(dir, '.env'), 'APP_NAME=ServerOS\nAPP_KEY=\nAPP_DEBUG=true\n');
    setConfig({ 'app.key': null, 'app.env': 'local' });
    await artisan('key:generate').expectsOutputToContain('Application key set successfully.').assertSuccessful();
    const env = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    const key = /^APP_KEY=(.*)$/m.exec(env)![1];
    expect(env).toBe(`APP_NAME=ServerOS\nAPP_KEY=${key}\nAPP_DEBUG=true\n`);
    expect(() => new Encrypter(Buffer.from(key.slice(7), 'base64'))).not.toThrow();
    expect(process.env.APP_KEY).toBe(key);
});

it('fails without an APP_KEY line, and in production needs --force to replace a key', async () => {
    fs.writeFileSync(path.join(dir, '.env'), 'APP_NAME=ServerOS\n');
    setConfig({ 'app.key': null, 'app.env': 'local' });
    await artisan('key:generate').expectsOutputToContain('No APP_KEY variable was found').assertFailed();

    const old = Encrypter.generateKey();
    fs.writeFileSync(path.join(dir, '.env'), `APP_KEY=${old}\n`);
    setConfig({ 'app.key': old, 'app.env': 'production' });
    await artisan('key:generate').expectsOutputToContain('--force').assertFailed();
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toBe(`APP_KEY=${old}\n`);
    await artisan('key:generate', { '--force': true }).assertSuccessful();
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).not.toContain(old);
});
