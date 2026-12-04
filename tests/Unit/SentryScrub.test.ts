/** tests/Unit/SentryScrubTest.php */
import { expect, it } from 'vitest';
import { Scrub, type SentryEvent } from '@/server/support/Sentry/Scrub';

it('masks secrets, emails and SQL values in text', () => {
    const text = Scrub.text('SQLSTATE[23505]: dup (Connection: pgsql, SQL: insert into "users" ("email", "id") values (sam@example.com, 42))');
    expect(text).not.toContain('sam@example.com');
    expect(text).not.toContain('42');
    expect(text).toContain('insert into "users"');

    expect(Scrub.text('password=hunter2 and token: abc.def')).toBe('password=[filtered] and token: [filtered]');
    expect(Scrub.text('Authorization: Bearer abc123.xyz')).not.toContain('abc123');
    expect(Scrub.text(`key sosd_${'a'.repeat(20)} here`)).toBe('key [filtered] here');
    expect(Scrub.text('mail sam@example.com failed')).toBe('mail [email] failed');
    expect(Scrub.text('Undefined variable $machine in Show.php')).toBe('Undefined variable $machine in Show.php');
});

it('drops request data and the user, and scrubs exceptions, breadcrumbs and extra', () => {
    const event: SentryEvent = {
        request: { method: 'POST', url: 'https://serveros.com/login?next=/x', data: { password: 'hunter2' }, cookies: { s: '1' } },
        user: { id: '7' },
        exception: { values: [{ type: 'RuntimeException', value: 'token=supersecretvalue' }] },
        breadcrumbs: [{ level: 'info', type: 'default', category: 'db.sql', message: "select 1 where email = 'a@b.co'", data: { bindings: ['a@b.co'] } }],
        extra: { api_key: 'k', note: 'from a@b.co' },
    };

    const out = Scrub.beforeSend(event);

    expect(out.request).toEqual({ method: 'POST', url: 'https://serveros.com/login' });
    expect(out.user ?? null).toBeNull();
    expect(out.exception!.values![0].value).toBe('token=[filtered]');
    expect(out.breadcrumbs![0].data).toEqual({ bindings: '[filtered]' });
    expect(out.breadcrumbs![0].message).not.toContain('a@b.co');
    expect(out.extra).toEqual({ api_key: '[filtered]', note: 'from [email]' });
});
