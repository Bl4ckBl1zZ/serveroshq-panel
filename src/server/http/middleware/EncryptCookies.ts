/**
 * Entry kept at this path for the test harness: `encryptCookieForTest(name, value)`
 * encrypts a cookie the way EncryptCookies would (excepted cookies stay plain),
 * like Laravel's `withCookie()` in tests. The middleware is framework/EncryptCookies.ts.
 */
import { encryptCookieValue, isUnencryptedCookie } from '../cookies';

export { encryptCookies } from './framework/EncryptCookies';

export function encryptCookieForTest(name: string, value: string): string {
    return isUnencryptedCookie(name) ? value : encryptCookieValue(name, value);
}
