/** Fakes and facades installed in one test never leak into the next. */
import { describe, expect, it } from 'vitest';
import { Http } from '@/server/httpClient';
import { Queue } from '@/server/queue';
import { Mail } from '@/server/mail';
import { Event } from '@/server/events';
import { Notification } from '@/server/notifications';
import { config } from '@tests/harness';
import { config as readConfig } from '@/server/laravel/config';

let firstHttp: unknown = null;

describe('isolation between tests', () => {
    it('installs fakes and config', () => {
        Http.fake({ '*': Http.response('faked') });
        firstHttp = Http.getFacadeRoot();
        Queue.fake();
        Mail.fake();
        Event.fake();
        Notification.fake();
        config({ 'app.name': 'Changed' });
        expect(readConfig('app.name')).toBe('Changed');
    });

    it('starts the next test without them', () => {
        expect(readConfig('app.name')).not.toBe('Changed');
        expect(() => Queue.assertNothingPushed()).toThrow();
        expect(() => Mail.assertNothingSent()).toThrow();
        expect(() => Event.assertNothingDispatched()).toThrow();
        expect(() => Notification.assertNothingSent()).toThrow();
        expect(Http.getFacadeRoot()).not.toBe(firstHttp);
    });
});
