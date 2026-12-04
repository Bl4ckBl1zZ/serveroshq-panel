/**
 * The Http facade (Illuminate\Support\Facades\Http): outbound HTTP for the whole app,
 * with Laravel's fakes for tests.
 *
 *   import { Http, ConnectionException } from '@/server/httpClient';
 *
 *   const response = await Http.timeout(5).acceptJson().withToken(token).get('https://api.example.com/x', { page: 2 });
 *   if (response.failed()) ...
 *
 *   // tests
 *   Http.preventStrayRequests();
 *   Http.fake({ 'api.github.com/*': Http.response({ id: 1 }), '*': Http.response('ok') });
 *   Http.assertSent((request) => request.url() === 'https://api.github.com/user' && request.hasHeader('Authorization'));
 *   Http.recorded();    // [request, response | null][]
 *   Http.swap(new Factory());
 *
 * PHP's ArrayAccess shortcuts: `$request['key']` is `request.data().key` (or `request.get('a.b')`),
 * `$response['key']` is `response.json('key')`. Every send returns a Promise<Response>.
 * The harness calls `resetHttpFakes()` between tests.
 */
import { app, facade } from '@/server/laravel/container';
import { Factory } from './Factory';

export const HTTP_FACTORY_KEY = 'http.client';

export const Http = facade<Factory>(HTTP_FACTORY_KEY, () => new Factory());

/** Forget fakes, recordings and the stray guard (a fresh Factory on next use). */
export function resetHttpFakes(): void {
    app.forgetInstance(HTTP_FACTORY_KEY);
}

export { Factory, Pool } from './Factory';
export type { FakeCallback, FakeMap, FakeValue, RecordedPair } from './Factory';
export { PendingRequest, USER_AGENT } from './PendingRequest';
export type { Options as HttpOptions, RequestMiddleware, ResponseMiddleware, RetryWhen } from './PendingRequest';
export { Request, ClientRequest } from './Request';
export type { MultipartPart } from './Request';
export { Response } from './Response';
export { ResponseSequence, FakeResponse, FailedConnection } from './fakes';
export { ConnectionException, HttpClientException, InvalidArgumentException, OutOfBoundsException, RequestException, StrayRequestException } from './exceptions';
export { CURLOPT_RESOLVE } from './transport';
export { strIs, httpBuildQuery, parseStr, phpJsonEncode, dataGet } from './php';
