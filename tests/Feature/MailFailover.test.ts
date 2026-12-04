/**
 * tests/Feature/MailFailoverTest.php
 */
import { expect, test } from 'vitest';
import { config, setConfig } from '@/server/laravel/config';
import { ArrayTransport, Mail, TransportException } from '@/server/mail';
import { TestEmail } from '@/server/mail/TestEmail';

test('mail tries Resend first, then Brevo', () => {
    expect(config('mail.mailers.failover.mailers')).toEqual(['resend', 'brevo']);
    expect(config('mail.mailers.brevo.host')).toBe('smtp-relay.brevo.com');
});

test('when the first mailer refuses, like Resend over its quota, the next one sends', async () => {
    Mail.extend('over-quota', () => ({
        send(): never {
            throw new TransportException('daily_quota_exceeded');
        },
        toString: () => 'over-quota',
    }));
    const backup = new ArrayTransport();
    Mail.extend('backup', () => backup);
    setConfig({ 'mail.mailers.quota': { transport: 'over-quota' } });
    setConfig({ 'mail.mailers.backup': { transport: 'backup' } });
    setConfig({ 'mail.mailers.failover.mailers': ['quota', 'backup'] });
    setConfig({ 'mail.default': 'failover' });

    await Mail.to('someone@example.com').send(new TestEmail());

    expect(backup.messages()).toHaveLength(1);
});
