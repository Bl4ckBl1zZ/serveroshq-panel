import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeLinear } from './FakeLinear';

const URL = 'https://api.linear.app/graphql';
const gql = (query: string, variables: Record<string, unknown> = {}, key: string = FakeLinear.KEY) => Http.withHeaders({ Authorization: key }).post(URL, { query, variables });

afterEach(() => resetHttpFakes());

describe('FakeLinear', () => {
    test('answers the viewer and teams', async () => {
        const linear = FakeLinear.install();
        expect((await gql('query { viewer { id } organization { id } }')).json('data.organization.urlKey')).toBe('acme');
        expect((await gql('query { teams(first: 50) { nodes { id } } }')).json('data.teams.nodes.1.key')).toBe('OPS');
        expect(linear.ops()).toEqual(['viewer', 'teams']);
    });

    test('answers a team with states, and null for another', async () => {
        FakeLinear.install();
        const eng = await gql('query($id: String!) { team(id: $id) { id } }', { id: 'team-1' });
        expect(eng.json('data.team.states.nodes')).toHaveLength(4);
        const ops = await gql('query($id: String!) { team(id: $id) { id } }', { id: 'team-2' });
        expect(ops.json('data.team')).toBeNull();
        expect(ops.json('data.issueLabels.nodes.0.name')).toBe('Incident');
    });

    test('creates, comments on and moves an issue', async () => {
        const linear = FakeLinear.install();
        const created = await gql('mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success } }', { input: { id: 'iss-1', teamId: 'team-1', title: 'Down' } });
        expect(created.json()).toEqual({ data: { issueCreate: { success: true, issue: { id: 'iss-1', identifier: 'ENG-101', url: 'https://linear.app/acme/issue/ENG-101' } } } });

        const again = await gql('mutation { issueCreate(input: $input) { success } }', { input: { id: 'iss-1' } });
        expect(again.json('data.issueCreate')).toEqual({ success: false, issue: null });

        await gql('mutation { commentCreate(input: $input) { success } }', { input: { issueId: 'iss-1', body: 'Still down' } });
        await gql('mutation { issueUpdate(id: $id, input: $input) { success } }', { id: 'iss-1', input: { stateId: 'state-done' } });
        expect(linear.issues['iss-1'].comments).toEqual(['Still down']);
        expect(linear.issues['iss-1'].stateId).toBe('state-done');

        const issue = await gql('query { issue(id: $id) { id } }', { id: 'iss-1' });
        expect(issue.json('data.issue.identifier')).toBe('ENG-101');
        expect((await gql('mutation { commentCreate(input: $input) { success } }', { input: { issueId: 'nope', body: 'x' } })).json('data.commentCreate.success')).toBe(false);
    });

    test('refuses a wrong key', async () => {
        const linear = FakeLinear.install();
        const response = await gql('query { viewer { id } }', {}, 'lin_api_wrong');
        expect(response.status()).toBe(400);
        expect(response.json('errors.0.extensions.code')).toBe('AUTHENTICATION_ERROR');
        expect(linear.calls).toEqual([{ op: 'viewer', variables: {} }]);
    });

    test('fails the next call, after doing the work when asked', async () => {
        const linear = FakeLinear.install();
        linear.failNext('issueCreate', 500, [], true);
        const failed = await gql('mutation { issueCreate(input: $input) { success } }', { input: { id: 'iss-9' } });
        expect(failed.status()).toBe(500);
        expect(failed.json('errors.0.message')).toBe('Internal server error');
        expect(Object.keys(linear.issues)).toEqual(['iss-9']);

        linear.failNext('viewer', 503, { errors: [{ message: 'busy' }] });
        expect((await gql('query { viewer { id } }')).json('errors.0.message')).toBe('busy');
    });

    test('an unknown operation answers an empty data list', async () => {
        FakeLinear.install();
        expect((await gql('query { rateLimitStatus { x } }')).body()).toBe('{"data":[]}');
    });
});
