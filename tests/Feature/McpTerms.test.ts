/** tests/Feature/McpTermsTest.php */
import { expect, test } from 'vitest';
import { UserFactory } from '@tests/factories';
import { actingAs, post, route, travel } from '@tests/harness';

test('accepting the MCP terms records when, once', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).from('/dashboard').post(route('mcp-terms.accept'), { accepted: true })).assertRedirect('/dashboard');

    const first = (await user.fresh())!.mcp_terms_accepted_at;
    expect(first).not.toBeNull();

    travel(1).day();
    await actingAs(user).post(route('mcp-terms.accept'), { accepted: true });

    expect((await user.fresh())!.mcp_terms_accepted_at!.equalTo(first!)).toBe(true);
});

test('the MCP terms must be explicitly accepted', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).post(route('mcp-terms.accept'), {})).assertSessionHasErrors('accepted');

    expect((await user.fresh())!.mcp_terms_accepted_at).toBeNull();
});

test('guests cannot accept the MCP terms', async () => {
    (await post(route('mcp-terms.accept'), { accepted: true })).assertRedirect(route('login'));
});
