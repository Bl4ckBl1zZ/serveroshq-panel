/**
 * tests/Unit/AnalyticsPrivacyTest.php. Pest ran resources/js/lib/analyticsPrivacy.ts in node
 * and read its JSON output; here the module (src/ui/lib/analyticsPrivacy.ts) is imported
 * and its results go through JSON the same way. The last case reads src/ui/lib/analytics.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import * as p from '@/ui/lib/analyticsPrivacy';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- read like PHP's json_decode arrays
function runAnalyticsPrivacy(script: () => unknown): any {
    return JSON.parse(JSON.stringify(script()));
}

it('keeps reset tokens, emails and invitation tokens out of analytics events', () => {
    const out = runAnalyticsPrivacy(() =>
        p.scrubEvent({
            event: '$pageview',
            properties: {
                $current_url: 'https://serveros.com/reset-password/abc123secret?email=a%40b.com',
                $pathname: '/reset-password/abc123secret',
                $referrer: 'https://acme.serveros.com/invitations/invtoken99#x',
                $heatmap_data: { 'https://serveros.com/_domain/handoff/hand0ff?x=1': [1] },
            },
            $set_once: { $initial_current_url: 'https://serveros.com/email/verify/7/deadbeef?expires=1&signature=s1g' },
        } as Parameters<typeof p.scrubEvent>[0]),
    );

    const json = JSON.stringify(out);
    for (const secret of ['abc123secret', 'a%40b.com', 'invtoken99', 'hand0ff', 'deadbeef', 's1g']) expect(json).not.toContain(secret);
    expect(out.properties.$current_url).toBe('https://serveros.com/reset-password/[redacted]');
    expect(out.properties.$pathname).toBe('/reset-password/[redacted]');
    expect(out.properties.$referrer).toBe('https://acme.serveros.com/invitations/[redacted]');
    expect(out.$set_once.$initial_current_url).toBe('https://serveros.com/email/verify/[redacted]');
});

it('leaves ordinary pages and campaign tags alone', () => {
    const out = runAnalyticsPrivacy(() => [
        p.scrubUrl('https://acme.serveros.com/machines/xyz'),
        p.scrubUrl('https://serveros.com/pricing?utm_source=x&token=y'),
        p.scrubUrl('$direct'),
        p.scrubRequest({ name: 'https://serveros.com/status/acme/unsubscribe/tok3n' }).name,
    ]);

    expect(out).toEqual([
        'https://acme.serveros.com/machines/xyz',
        'https://serveros.com/pricing?utm_source=x',
        '$direct',
        'https://serveros.com/status/acme/unsubscribe/[redacted]',
    ]);
});

it('scrubs page URLs nested in web vitals and custom domain status links', () => {
    const out = runAnalyticsPrivacy(() => {
        const event = p.scrubEvent({
            event: '$web_vitals',
            properties: {
                $current_url: 'https://serveros.com/reset-password/vit4lsecret?email=a%40b.com',
                $web_vitals_LCP_event: {
                    name: 'LCP',
                    $current_url: 'https://serveros.com/reset-password/vit4lsecret?email=a%40b.com',
                    navigationURL: 'https://serveros.com/reset-password/vit4lsecret',
                    attribution: { url: 'https://serveros.com/build/logo.png?v=2' },
                },
            },
        } as Parameters<typeof p.scrubEvent>[0]);

        return [
            event,
            p.scrubUrl('https://status.acme.com/unsubscribe/sub5cr1ber'),
            p.scrubUrl('https://acme.com/status/subscribe/sub5cr1ber'),
            p.scrubRequest({ name: 'https://acme.serveros.com/login', requestBody: '{"password":"hunter2"}', responseBody: 'ok' }),
        ];
    });

    const json = JSON.stringify(out);
    for (const secret of ['vit4lsecret', 'a%40b.com', 'sub5cr1ber', 'hunter2']) expect(json).not.toContain(secret);
    expect(out[0].properties.$web_vitals_LCP_event.attribution.url).toBe('https://serveros.com/build/logo.png');
    expect(out[1]).toBe('https://status.acme.com/unsubscribe/[redacted]');
    expect(out[3]).toEqual({ name: 'https://acme.serveros.com/login' });
});

it('masks panel text in analytics and scrubs every event', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/ui/lib/analytics.ts'), 'utf8');

    expect(source).toContain('before_send: (event) => scrubEvent(event)');
    expect(source).toContain("mask_all_text: source === 'panel'");
    expect(source).toContain("maskTextSelector: source === 'panel' ? '*' : null");
    expect(source).toContain('maskCapturedNetworkRequestFn');
});
