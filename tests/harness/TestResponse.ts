/**
 * Illuminate\Testing\TestResponse for the Vitest harness. Every assertion
 * returns `this`, so Pest chains port line by line:
 *
 *   (await get(url)).assertOk().assertInertia((page) => page.component('workspace/Machines'));
 *   (await post(url, data)).assertRedirect(route('machines.index', { workspace })).assertSessionHasNoErrors();
 */
import { expect } from 'vitest';
import type { HttpResponse } from '@/server/http/responses';
import type { Request } from '@/server/http/Request';
import type { Session } from '@/server/http/session';
import { route } from '@/server/http/router';
import { AssertableInertia, AssertableJson, arrGet, arrHas, assertFlashHas, assertFlashMissing, phpSame, type InertiaPageLike } from './AssertableJson';
import { escapeHtml } from '@/server/http/inertia';
import { decryptString } from '@/server/laravel/encrypter';

export class TestResponse {
    readonly status: number;
    readonly headers: Headers;
    readonly content: string;
    readonly baseResponse: HttpResponse;

    constructor(
        res: HttpResponse,
        content: string,
        readonly request: Request,
        readonly session: Session | null,
        /** The base URL `url('/x')` resolves against (the request's root). */
        readonly root: string,
    ) {
        this.baseResponse = res;
        this.status = res.status;
        this.headers = res.headers;
        this.content = content;
    }

    /** Laravel shows the last exception when a status assertion fails. */
    protected exceptionHint(): string {
        const e = (this.baseResponse as HttpResponse & { exception?: unknown }).exception;
        if (!e) return '';
        return `\n\nThe following exception occurred during the last request:\n\n${e instanceof Error ? (e.stack ?? e.message) : String(e)}`;
    }

    protected statusHint(): string {
        if (this.status >= 500) return this.exceptionHint();
        if (this.status === 422 && this.json()) return `\n\n${JSON.stringify(this.json(), null, 2)}`;
        const errors = this.session?.get('errors.default');
        if (errors) return `\n\nThe following errors occurred during the last request:\n\n${JSON.stringify(errors, null, 2)}`;
        if (this.status >= 300 && this.status < 400) return `\n\nRedirect to: ${this.headers.get('location')}`;
        return this.exceptionHint();
    }

    // ------------------------------------------------------------ status

    assertStatus(status: number): this {
        expect(this.status, `Expected response status code [${status}] but received ${this.status}.${this.statusHint()}`).toBe(status);
        return this;
    }
    assertOk() { return this.assertStatus(200); }
    assertCreated() { return this.assertStatus(201); }
    assertAccepted() { return this.assertStatus(202); }
    assertNoContent(status = 204) {
        this.assertStatus(status);
        expect(this.content, 'Response content is not empty.').toBe('');
        return this;
    }
    assertMovedPermanently() { return this.assertStatus(301); }
    assertFound() { return this.assertStatus(302); }
    assertBadRequest() { return this.assertStatus(400); }
    assertUnauthorized() { return this.assertStatus(401); }
    assertPaymentRequired() { return this.assertStatus(402); }
    assertForbidden() { return this.assertStatus(403); }
    assertNotFound() { return this.assertStatus(404); }
    assertMethodNotAllowed() { return this.assertStatus(405); }
    assertConflict() { return this.assertStatus(409); }
    assertGone() { return this.assertStatus(410); }
    assertUnprocessable() { return this.assertStatus(422); }
    assertTooManyRequests() { return this.assertStatus(429); }
    assertInternalServerError() { return this.assertStatus(500); }
    assertServiceUnavailable() { return this.assertStatus(503); }
    assertSuccessful(): this {
        expect(this.status >= 200 && this.status < 300, `Expected response status code [>=200, <300] but received ${this.status}.${this.statusHint()}`).toBe(true);
        return this;
    }
    assertServerError(): this {
        expect(this.status >= 500 && this.status < 600, `Expected response status code [>=500, <600] but received ${this.status}.`).toBe(true);
        return this;
    }
    assertClientError(): this {
        expect(this.status >= 400 && this.status < 500, `Expected response status code [>=400, <500] but received ${this.status}.`).toBe(true);
        return this;
    }

    // ------------------------------------------------------------ redirects

    /** url($uri) against the last request's root, like Laravel's UrlGenerator in tests. */
    protected absolute(uri: string): string {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(uri)) return uri.replace(/\/+$/, '');
        const p = uri.replace(/^\/+/, '');
        return (this.root + (p ? '/' + p : '')).replace(/\/+$/, '');
    }

    protected location(): string {
        return (this.headers.get('location') ?? '').replace(/\/+$/, '');
    }

    protected assertIsRedirect(): void {
        expect([201, 301, 302, 303, 307, 308].includes(this.status) && this.headers.has('location'), `Response status code [${this.status}] is not a redirect status code.${this.statusHint()}`).toBe(true);
    }

    assertRedirect(uri?: string): this {
        this.assertIsRedirect();
        // Laravel compares url()->to() of both sides, so a relative Location matches its absolute form.
        if (uri !== undefined) expect(this.absolute(this.location())).toBe(this.absolute(uri));
        return this;
    }

    assertRedirectContains(uri: string): this {
        this.assertIsRedirect();
        expect(this.location(), `Redirect location [${this.location()}] does not contain [${uri}].`).toContain(uri);
        return this;
    }

    assertRedirectToRoute(name: string, params: unknown = {}): this {
        return this.assertRedirect(route(name, params));
    }

    assertRedirectBack(): this {
        this.assertIsRedirect();
        const previous = this.request.header('referer') ?? this.session?.previousUrl() ?? this.root;
        expect(this.location()).toBe(this.absolute(previous));
        return this;
    }

    // ------------------------------------------------------------ headers & cookies

    assertHeader(name: string, value?: string): this {
        expect(this.headers.has(name), `Header [${name}] not present on response.`).toBe(true);
        if (value !== undefined) expect(this.headers.get(name), `Header [${name}] was found, but value [${this.headers.get(name)}] does not match [${value}].`).toBe(value);
        return this;
    }

    assertHeaderMissing(name: string): this {
        expect(this.headers.has(name), `Unexpected header [${name}] is present on response.`).toBe(false);
        return this;
    }

    protected cookie(name: string) {
        return [...this.baseResponse.cookies].reverse().find((c) => c.name === name);
    }

    /** assertCookie(name, value?, encrypted = true): encrypted cookies are decrypted (and their value prefix dropped) first. */
    assertCookie(name: string, value?: string, encrypted = true): this {
        const c = this.cookie(name);
        expect(c, `Cookie [${name}] not present on response.`).toBeTruthy();
        if (value !== undefined) {
            let actual = c!.value;
            if (encrypted) {
                try {
                    actual = decryptString(actual);
                } catch {
                    // A cookie the app left unencrypted (EncryptCookies except list).
                }
                actual = actual.replace(/^[0-9a-f]{40}\|/, '');
            }
            expect(actual, `Cookie [${name}] was found, but value [${actual}] does not match [${value}].`).toBe(value);
        }
        return this;
    }

    assertPlainCookie(name: string, value?: string): this {
        return this.assertCookie(name, value, false);
    }

    assertCookieExpired(name: string): this {
        const c = this.cookie(name);
        expect(c && (c.minutes ?? 0) < 0, `Cookie [${name}] is not expired.`).toBe(true);
        return this;
    }

    assertCookieMissing(name: string): this {
        expect(this.cookie(name), `Cookie [${name}] is present on response.`).toBeUndefined();
        return this;
    }

    assertDownload(filename?: string): this {
        const disposition = this.headers.get('content-disposition') ?? '';
        expect(disposition.toLowerCase().startsWith('attachment'), 'Response does not offer a file download.').toBe(true);
        if (filename) expect(disposition).toContain(filename);
        return this;
    }

    // ------------------------------------------------------------ body

    getContent(): string {
        return this.content;
    }

    /** Decoded JSON body (or a value at a dot path). */
    json(path?: string): unknown {
        let decoded: unknown;
        try {
            decoded = JSON.parse(this.content);
        } catch {
            return undefined;
        }
        return path === undefined ? decoded : arrGet(decoded, path);
    }

    decodeResponseJson(): unknown {
        const v = this.json();
        expect(v, 'Invalid JSON was returned from the route.').not.toBeUndefined();
        return v;
    }

    /** assertJson(subset) or assertJson(json => json.where(...)). */
    assertJson(value: Record<string, unknown> | unknown[] | ((json: AssertableJson) => unknown), strict = false): this {
        const actual = this.decodeResponseJson();
        if (typeof value === 'function') {
            const json = AssertableJson.fromArray(actual);
            value(json);
            if (strict) json.interacted();
            return this;
        }
        if (strict) return this.assertExactJson(value);
        expectSubset(actual, value, '');
        return this;
    }

    assertExactJson(value: unknown): this {
        const actual = this.decodeResponseJson();
        expect(phpSame(value, actual), `Failed asserting that two JSON documents are equal.\n${JSON.stringify(actual, null, 2)}`).toBe(true);
        return this;
    }

    assertJsonPath(path: string, expected: unknown): this {
        const actual = arrGet(this.decodeResponseJson(), path);
        if (typeof expected === 'function') {
            expect((expected as (v: unknown) => unknown)(actual), `Failed asserting that the closure on [${path}] returned true.`).toBe(true);
        } else {
            expect(actual, `Failed asserting that [${path}] matches.`).toStrictEqual(expected);
        }
        return this;
    }

    assertJsonMissingPath(path: string): this {
        expect(arrHas(this.decodeResponseJson(), path), `Property [${path}] was found while it was expected to be missing.`).toBe(false);
        return this;
    }

    assertJsonCount(count: number, path?: string): this {
        const v = path ? arrGet(this.decodeResponseJson(), path) : this.decodeResponseJson();
        const n = Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0;
        expect(n, `Failed to assert that the response count matched the expected ${count}`).toBe(count);
        return this;
    }

    assertJsonStructure(structure: unknown[] | Record<string, unknown>, data: unknown = this.decodeResponseJson()): this {
        checkStructure(structure, data);
        return this;
    }

    assertJsonFragment(fragment: Record<string, unknown>): this {
        const haystack = JSON.stringify(this.decodeResponseJson());
        for (const [k, v] of Object.entries(fragment)) {
            const needle = `${JSON.stringify(k)}:${JSON.stringify(v)}`;
            expect(haystack, `Unable to find JSON fragment ${needle}`).toContain(needle);
        }
        return this;
    }

    assertJsonMissing(fragment: Record<string, unknown>): this {
        const haystack = JSON.stringify(this.decodeResponseJson());
        for (const [k, v] of Object.entries(fragment)) expect(haystack).not.toContain(`${JSON.stringify(k)}:${JSON.stringify(v)}`);
        return this;
    }

    /** 422 JSON `errors` has these keys (or key => message substring). */
    assertJsonValidationErrors(errors: string | string[] | Record<string, string | string[]>, responseKey = 'errors'): this {
        const bag = (arrGet(this.decodeResponseJson(), responseKey) ?? {}) as Record<string, string[]>;
        for (const [key, messages] of normaliseErrorSpec(errors)) {
            expect(Object.keys(bag), `Failed to find a validation error in the response for key: '${key}'\n\n${JSON.stringify(bag, null, 2)}`).toContain(key);
            for (const m of messages) {
                expect(
                    bag[key].some((x) => x.includes(m)),
                    `Failed to find a validation error for key and message: '${key}' => '${m}'\n\n${JSON.stringify(bag, null, 2)}`,
                ).toBe(true);
            }
        }
        return this;
    }

    assertJsonMissingValidationErrors(keys?: string | string[], responseKey = 'errors'): this {
        const json = this.json() as Record<string, unknown> | undefined;
        const bag = (json && (arrGet(json, responseKey) as Record<string, unknown>)) ?? {};
        if (keys === undefined) {
            expect(Object.keys(bag), 'Response has unexpected validation errors.').toEqual([]);
            return this;
        }
        for (const k of Array.isArray(keys) ? keys : [keys]) expect(Object.keys(bag), `Found unexpected validation error for key: '${k}'`).not.toContain(k);
        return this;
    }

    assertSee(value: string | string[], escape = true): this {
        for (const v of Array.isArray(value) ? value : [value]) expect(this.content, `Failed asserting that the response contains '${v}'.`).toContain(escape ? escapeHtml(v) : v);
        return this;
    }

    assertSeeInOrder(values: string[], escape = true): this {
        let pos = 0;
        for (const v of values) {
            const i = this.content.indexOf(escape ? escapeHtml(v) : v, pos);
            expect(i, `Failed asserting that '${v}' appears in order.`).toBeGreaterThanOrEqual(0);
            pos = i + 1;
        }
        return this;
    }

    assertSeeText(value: string | string[], escape = true): this {
        const text = this.content.replace(/<[^>]*>/g, '');
        for (const v of Array.isArray(value) ? value : [value]) expect(text).toContain(escape ? escapeHtml(v) : v);
        return this;
    }

    assertDontSee(value: string | string[], escape = true): this {
        for (const v of Array.isArray(value) ? value : [value]) expect(this.content, `Failed asserting that the response does not contain '${v}'.`).not.toContain(escape ? escapeHtml(v) : v);
        return this;
    }

    assertDontSeeText(value: string | string[], escape = true): this {
        const text = this.content.replace(/<[^>]*>/g, '');
        for (const v of Array.isArray(value) ? value : [value]) expect(text).not.toContain(escape ? escapeHtml(v) : v);
        return this;
    }

    assertContent(value: string): this {
        expect(this.content).toBe(value);
        return this;
    }

    assertStreamedContent(value: string): this {
        return this.assertContent(value);
    }

    // ------------------------------------------------------------ session

    protected requireSession(): Session {
        expect(this.session, 'Session is missing.').toBeTruthy();
        return this.session!;
    }

    assertSessionHas(key: string | Record<string, unknown>, value?: unknown): this {
        const s = this.requireSession();
        if (typeof key === 'object') {
            for (const [k, v] of Object.entries(key)) this.assertSessionHas(k, v);
            return this;
        }
        if (arguments.length < 2) {
            expect(s.has(key), `Session is missing expected key [${key}].`).toBe(true);
            return this;
        }
        const actual = s.get(key);
        if (typeof value === 'function') expect((value as (v: unknown) => unknown)(actual)).toBe(true);
        else expect(actual).toEqual(value);
        return this;
    }

    assertSessionHasAll(bindings: Record<string, unknown>): this {
        return this.assertSessionHas(bindings);
    }

    assertSessionMissing(key: string | string[]): this {
        const s = this.requireSession();
        for (const k of Array.isArray(key) ? key : [key]) expect(s.has(k), `Session has unexpected key [${k}].`).toBe(false);
        return this;
    }

    assertSessionHasInput(key: string, value?: unknown): this {
        const s = this.requireSession();
        expect(s.hasOldInput(key), `Session is missing expected key [${key}].`).toBe(true);
        if (arguments.length > 1) expect(s.getOldInput(key)).toEqual(value);
        return this;
    }

    protected errorBag(bag = 'default'): Record<string, string[]> {
        return (this.session?.get<Record<string, Record<string, string[]>>>('errors', {}) ?? {})[bag] ?? {};
    }

    /** assertSessionHasErrors('email') / (['email', 'name']) / ({ email: 'The email field is required.' }). */
    assertSessionHasErrors(keys: string | string[] | Record<string, string | string[]> = [], _format: string | null = null, bag = 'default'): this {
        this.requireSession();
        const errors = this.errorBag(bag);
        const spec = normaliseErrorSpec(keys);
        if (spec.length === 0) {
            expect(Object.keys(errors).length > 0, 'Session is missing expected key [errors].').toBe(true);
            return this;
        }
        for (const [key, messages] of spec) {
            expect(Object.keys(errors), `Session missing error: ${key}\n\nThe following errors occurred during the last request:\n\n${JSON.stringify(errors, null, 2)}`).toContain(key);
            for (const m of messages) expect(errors[key], `Session error for [${key}] does not contain [${m}].`).toContain(m);
        }
        return this;
    }

    assertSessionHasErrorsIn(bag: string, keys: string | string[] | Record<string, string> = []): this {
        return this.assertSessionHasErrors(keys, null, bag);
    }

    assertSessionHasNoErrors(): this {
        const all = this.session?.get<Record<string, Record<string, string[]>>>('errors', {}) ?? {};
        const flat = Object.values(all).flatMap((b) => Object.entries(b));
        expect(flat, `Session has unexpected errors:\n\n${JSON.stringify(all, null, 2)}${this.status >= 500 ? this.exceptionHint() : ''}`).toEqual([]);
        return this;
    }

    assertSessionDoesntHaveErrors(keys: string | string[] = [], _format: string | null = null, bag = 'default'): this {
        const list = Array.isArray(keys) ? keys : [keys];
        if (list.length === 0) return this.assertSessionHasNoErrors();
        const errors = this.errorBag(bag);
        for (const k of list) expect(Object.keys(errors), `Session has unexpected error: ${k}`).not.toContain(k);
        return this;
    }

    // ------------------------------------------------------------ inertia

    inertiaPage(): InertiaPageLike {
        const page = this.baseResponse.original as InertiaPageLike | null;
        expect(page && typeof page === 'object' && 'component' in page && 'props' in page, `Not a valid Inertia response.${this.statusHint()}`).toBe(true);
        return page!;
    }

    inertiaProps(name?: string): unknown {
        const props = this.inertiaPage().props;
        return name === undefined ? props : arrGet(props, name);
    }

    assertInertia(callback?: (page: AssertableInertia) => unknown): this {
        const page = this.inertiaPage();
        if (callback) callback(new AssertableInertia(JSON.parse(JSON.stringify(page)) as InertiaPageLike));
        return this;
    }

    /** Inertia::flash data stored in the session (`inertia.flash_data`). */
    assertInertiaFlash(key: string, ...expected: unknown[]): this {
        assertFlashHas(this.requireSession().get<Record<string, unknown>>('inertia.flash_data', {}), key, ...expected);
        return this;
    }

    assertInertiaFlashMissing(key: string): this {
        assertFlashMissing(this.requireSession().get<Record<string, unknown>>('inertia.flash_data', {}), key);
        return this;
    }

    /** The response's original value (JSON data, inertia page). */
    original(): unknown {
        return this.baseResponse.original;
    }
}

function normaliseErrorSpec(errors: string | string[] | Record<string, string | string[]>): [string, string[]][] {
    if (typeof errors === 'string') return [[errors, []]];
    if (Array.isArray(errors)) return errors.map((k) => [k, []]);
    return Object.entries(errors).map(([k, v]) => (/^\d+$/.test(k) ? [String(v), []] : [k, Array.isArray(v) ? v : [v]]));
}

function expectSubset(actual: unknown, expected: unknown, path: string): void {
    if (expected !== null && typeof expected === 'object') {
        expect(actual !== null && typeof actual === 'object', `Unable to find JSON: [${path}] is not an object/array.`).toBe(true);
        for (const [k, v] of Object.entries(expected as Record<string, unknown>)) {
            const a = (actual as Record<string, unknown>)[k];
            expect(k in (actual as object), `Unable to find JSON key [${path ? path + '.' : ''}${k}] in response.\n${JSON.stringify(actual, null, 2)}`).toBe(true);
            expectSubset(a, v, path ? `${path}.${k}` : k);
        }
        return;
    }
    expect(actual, `JSON value at [${path}] does not match.`).toEqual(expected);
}

function checkStructure(structure: unknown, data: unknown): void {
    if (Array.isArray(structure)) {
        for (const key of structure) {
            if (typeof key === 'string') expect(data !== null && typeof data === 'object' && key in (data as object), `Missing JSON key [${key}].`).toBe(true);
            else checkStructure(key, data);
        }
        return;
    }
    if (structure && typeof structure === 'object') {
        for (const [key, sub] of Object.entries(structure as Record<string, unknown>)) {
            if (key === '*') {
                expect(Array.isArray(data) || (data !== null && typeof data === 'object')).toBe(true);
                for (const item of Object.values(data as object)) checkStructure(sub, item);
            } else {
                expect(data !== null && typeof data === 'object' && key in (data as object), `Missing JSON key [${key}].`).toBe(true);
                checkStructure(sub, (data as Record<string, unknown>)[key]);
            }
        }
    }
}
