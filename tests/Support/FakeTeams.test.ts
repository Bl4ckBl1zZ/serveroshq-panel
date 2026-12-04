import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeTeams } from './FakeTeams';

const card = (title: string) => ({
    type: 'message',
    attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: { type: 'AdaptiveCard', body: [{ type: 'TextBlock', text: title }] } }],
});

afterEach(() => resetHttpFakes());

describe('FakeTeams', () => {
    test('takes a card on the signed URL and answers 202', async () => {
        const teams = FakeTeams.install();
        const response = await Http.post(FakeTeams.URL, card('api is down'));
        expect(response.status()).toBe(202);
        expect(response.body()).toBe('');
        expect(teams.titles()).toEqual(['api is down']);
        expect(teams.cards[0].type).toBe('AdaptiveCard');
    });

    test('refuses a URL without the signature', async () => {
        const teams = FakeTeams.install();
        const response = await Http.post(FakeTeams.URL.replace('sig=fake-teams-signature-for-tests', 'sig=nope'), card('x'));
        expect(response.status()).toBe(401);
        expect(response.json()).toEqual({ error: { code: 'DirectApiAuthorizationRequired' } });
        expect(teams.cards).toEqual([]);
    });

    test('refuses a message without an adaptive card', async () => {
        FakeTeams.install();
        const response = await Http.post(FakeTeams.URL, { type: 'message', text: 'plain' });
        expect(response.status()).toBe(400);
        expect(response.json('error.code')).toBe('InvalidRequestContent');
    });

    test('fails the next post', async () => {
        const teams = FakeTeams.install();
        teams.failNext(404);
        const failed = await Http.post(FakeTeams.URL, card('x'));
        expect(failed.status()).toBe(404);
        expect(failed.json()).toEqual({ error: { code: 'WorkflowNotFound', message: 'The workflow could not be found.' } });
        expect((await Http.post(FakeTeams.URL, card('y'))).status()).toBe(202);
        expect(teams.titles()).toEqual(['y']);
    });
});
