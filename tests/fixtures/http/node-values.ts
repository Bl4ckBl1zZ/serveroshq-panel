/**
 * Writes node-values.json: cookie values made by the TypeScript port, which
 * make-fixtures.php then decrypts with Laravel (proving Laravel reads ours).
 *
 *   cd next && APP_KEY=base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0= npx tsx tests/fixtures/http/node-values.ts
 *   ORACLE_ENV="-e APP_KEY=..." port/oracle/run.sh php next/tests/fixtures/http/make-fixtures.php
 */
import fs from 'node:fs';
import path from 'node:path';
import { encryptCookieValue } from '@/server/http/cookies';
import { GUARD_HASH } from '@/server/auth/SessionGuard';

const sessionId = 'NodeMadeSessionId0123456789abcdefghijABC';
const remember = `7|${'r'.repeat(60)}|${'h'.repeat(64)}`;
const xsrf = 'NodeMadeCsrfToken0123456789abcdefghijABC';
const out = {
    session: { name: 'serveros-session', plain: sessionId, value: encryptCookieValue('serveros-session', sessionId) },
    remember: { name: `remember_web_${GUARD_HASH}`, plain: remember, value: encryptCookieValue(`remember_web_${GUARD_HASH}`, remember) },
    xsrf: { name: 'XSRF-TOKEN', plain: xsrf, value: encryptCookieValue('XSRF-TOKEN', xsrf) },
};
fs.writeFileSync(path.join(import.meta.dirname, 'node-values.json'), JSON.stringify(out, null, 4) + '\n');
console.log('wrote node-values.json');
