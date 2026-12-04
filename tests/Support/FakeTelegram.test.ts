import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeTelegram } from './FakeTelegram';

const BOT = `https://api.telegram.org/bot${FakeTelegram.TOKEN}/`;

afterEach(() => resetHttpFakes());

describe('FakeTelegram', () => {
    test('answers getMe for its token', async () => {
        const telegram = FakeTelegram.install();
        const response = await Http.post(BOT + 'getMe');
        expect(response.json()).toEqual({ ok: true, result: { id: 123456789, is_bot: true, first_name: 'Acme alerts', username: 'acme_alerts_bot' } });
        expect(telegram.methods()).toEqual(['getMe']);
    });

    test('refuses another token, and a URL that is not a method without recording it', async () => {
        const telegram = FakeTelegram.install();
        const refused = await Http.post('https://api.telegram.org/bot1:wrong/getMe');
        expect(refused.status()).toBe(401);
        expect(refused.json('description')).toBe('Unauthorized');

        const notFound = await Http.post(BOT + 'send/message');
        expect(notFound.status()).toBe(404);
        expect(telegram.calls).toHaveLength(1);
    });

    test('keeps the webhook and commands', async () => {
        const telegram = FakeTelegram.install();
        await Http.post(BOT + 'setWebhook', { url: 'https://serveros.test/telegram/webhook', secret_token: 's' });
        await Http.post(BOT + 'setMyCommands', { commands: [{ command: 'ack', description: 'Acknowledge' }] });
        expect(telegram.webhook).toEqual({ url: 'https://serveros.test/telegram/webhook', secret_token: 's' });
        expect(telegram.commands).toEqual([{ command: 'ack', description: 'Acknowledge' }]);
        expect((await Http.post(BOT + 'deleteWebhook')).json('result')).toBe(true);
        expect(telegram.webhook).toBeNull();
    });

    test('sends and edits messages', async () => {
        const telegram = FakeTelegram.install();
        const sent = await Http.post(BOT + 'sendMessage', { chat_id: 42, text: 'Down' });
        expect(sent.json()).toEqual({ ok: true, result: { message_id: 100, chat: { id: 42 }, text: 'Down' } });

        const edited = await Http.post(BOT + 'editMessageText', { chat_id: 42, message_id: '100', text: 'Up' });
        expect(edited.json('result')).toEqual({ message_id: 100, text: 'Up' });
        expect(telegram.messages[100]).toEqual({ chat_id: 42, text: 'Up', reply_markup: null });

        const missing = await Http.post(BOT + 'editMessageText', { chat_id: 42, message_id: 7, text: 'x' });
        expect(missing.status()).toBe(400);
        expect(missing.json('description')).toBe('Bad Request: message to edit not found');
        expect(telegram.sent('sendMessage')).toEqual([{ chat_id: 42, text: 'Down' }]);
    });

    test('fails the next call with its description', async () => {
        const telegram = FakeTelegram.install();
        telegram.failNext('sendMessage', 403, 'Forbidden: bot was blocked by the user');
        const failed = await Http.post(BOT + 'sendMessage', { chat_id: 42, text: 'x' });
        expect(failed.status()).toBe(403);
        expect(failed.json()).toEqual({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' });
        expect((await Http.post(BOT + 'sendMessage', { chat_id: 42, text: 'x' })).json('ok')).toBe(true);
    });

    test('an unknown method is 404', async () => {
        FakeTelegram.install();
        expect((await Http.post(BOT + 'getUpdates')).json('description')).toBe('Not Found: method not found');
    });
});
