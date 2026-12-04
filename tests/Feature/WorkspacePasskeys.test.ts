/**
 * tests/Feature/WorkspacePasskeysTest.php.
 *
 * PHP's AllowWorkspacePasskeys writes config('passkeys.allowed_origins') for the request;
 * here the addition lives on the request (one Node process serves many requests), so
 * "the config after handle()" is `allowedPasskeyOrigins(request)`, the value every
 * passkey check in that request reads (for a real request: the test response's `request`).
 */
import { expect, test } from 'vitest';
import { allowedPasskeyOrigins, allowWorkspacePasskeys } from '@/server/http/middleware/app/simple';
import { Request } from '@/server/http/Request';
import { HttpResponse } from '@/server/http/responses';
import type { User } from '@/server/models/User';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';

test('passkeys work on a workspace address, not on other domains', async () => {
    config({ 'app.domain': 'serveros.test' });
    config({ 'passkeys.allowed_origins': ['https://serveros.test'] });
    const pass = async () => new HttpResponse('');

    let request = new Request('https://cloud.serveros.test/acme/settings/security');
    await allowWorkspacePasskeys(request, pass);
    expect(allowedPasskeyOrigins(request)).toEqual(['https://serveros.test', 'https://cloud.serveros.test']);

    config({ 'passkeys.allowed_origins': ['https://serveros.test'] });
    request = new Request('https://serveros.test.evil.com/');
    await allowWorkspacePasskeys(request, pass);
    expect(allowedPasskeyOrigins(request)).toEqual(['https://serveros.test']);
    request = new Request('https://evilserveros.test/');
    await allowWorkspacePasskeys(request, pass);
    expect(allowedPasskeyOrigins(request)).toEqual(['https://serveros.test']);
});

test('a workspace page allows its own address for passkeys', async () => {
    const workspace = await WorkspaceFactory.new().create();

    const response = (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url())).assertOk();

    expect(allowedPasskeyOrigins(response.request)).toContain(`https://${workspace.host()}`);
});
