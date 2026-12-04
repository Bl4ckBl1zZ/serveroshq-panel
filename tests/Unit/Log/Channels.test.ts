/**
 * Log channels as config/logging.php sets them up with Monolog's handlers: daily and monthly
 * files with retention, a stack whose channels keep their own levels, the Slack webhook
 * payload, papertrail's syslog over UDP, and the null channel.
 */
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfig } from '@/server/laravel/config';
import { travelTo } from '@/server/laravel/clock';
import { LogManager, SlackWriter, SyslogUdpWriter } from '@/server/log';

let dir = '';

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logs-'));
    setConfig({ 'app.env': 'testing' });
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
});

describe('log channels', () => {
    it('writes daily files and keeps max_files of them, newest first', () => {
        for (const day of ['2026-11-28', '2026-11-29', '2026-11-30', 'other']) fs.writeFileSync(path.join(dir, `laravel-${day}.log`), 'old\n');
        setConfig({ 'logging.channels.daily': { driver: 'daily', path: path.join(dir, 'laravel.log'), level: 'debug', max_files: 2 } });
        travelTo(new Date('2026-12-01T10:00:00Z'));
        new LogManager().channel('daily').info('Deploy done', { app: 7 });
        expect(fs.readdirSync(dir).sort()).toEqual(['laravel-2026-11-30.log', 'laravel-2026-12-01.log', 'laravel-other.log']);
        expect(fs.readFileSync(path.join(dir, 'laravel-2026-12-01.log'), 'utf8')).toBe('[2026-12-01 10:00:00] testing.INFO: Deploy done {"app":7} []\n');
    });

    it('names monthly files by month', () => {
        setConfig({ 'logging.channels.monthly': { driver: 'monthly', path: path.join(dir, 'laravel.log'), max_files: 3 } });
        travelTo(new Date('2026-12-04T10:00:00Z'));
        new LogManager().channel('monthly').warning('Disk nearly full');
        expect(fs.readdirSync(dir)).toEqual(['laravel-2026-12.log']);
    });

    it('keeps each stacked channel at its own level and drops the null channel', () => {
        setConfig({
            'logging.channels.stack': { driver: 'stack', channels: ['single', 'quiet', 'null'] },
            'logging.channels.single': { driver: 'single', path: path.join(dir, 'all.log'), level: 'debug' },
            'logging.channels.quiet': { driver: 'single', path: path.join(dir, 'errors.log'), level: 'error' },
            'logging.channels.null': { driver: 'monolog', handler: 'Monolog\\Handler\\NullHandler' },
        });
        const log = new LogManager().channel('stack');
        log.info('fine');
        log.error('broken');
        expect(fs.readFileSync(path.join(dir, 'all.log'), 'utf8').split('\n').filter(Boolean)).toHaveLength(2);
        expect(fs.readFileSync(path.join(dir, 'errors.log'), 'utf8')).toContain('testing.ERROR: broken');
    });

    it('posts records at the slack level to the webhook as Monolog formats them', async () => {
        const fetch = vi.fn(async () => new Response('ok'));
        vi.stubGlobal('fetch', fetch);
        setConfig({ 'logging.channels.slack': { driver: 'slack', url: 'https://hooks.slack.test/T1', username: 'ServerOS', emoji: ':boom:', level: 'critical' } });
        travelTo(new Date('2026-12-04T10:00:00Z'));
        const log = new LogManager().channel('slack');
        log.error('not sent');
        log.critical('Database down', { host: 'db-1', tries: [1, 2] });
        expect(fetch).toHaveBeenCalledTimes(1);
        const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('https://hooks.slack.test/T1');
        expect(JSON.parse(String(init.body))).toEqual({
            username: 'ServerOS',
            attachments: [
                {
                    fallback: 'Database down',
                    text: 'Database down',
                    color: 'danger',
                    fields: [
                        { title: 'Level', value: 'CRITICAL', short: false },
                        { title: 'Host', value: 'db-1', short: false },
                        { title: 'Tries', value: '```[\n    1,\n    2\n]```', short: false },
                    ],
                    mrkdwn_in: ['fields'],
                    ts: 1796378400,
                    footer: 'ServerOS',
                    footer_icon: ':boom:',
                    title: 'Message',
                },
            ],
            icon_emoji: ':boom:',
        });
        expect(new SlackWriter({ attachment: false }).payload('info', 'plain', {})).toEqual({ username: 'Laravel', text: 'plain', icon_emoji: ':boom:' });
    });

    it('sends papertrail lines over UDP in RFC 5424', async () => {
        const server = dgram.createSocket('udp4');
        await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve));
        const port = server.address().port;
        const got = new Promise<string>((resolve) => server.once('message', (m) => resolve(m.toString())));
        setConfig({ 'logging.channels.papertrail': { driver: 'monolog', handler: 'Monolog\\Handler\\SyslogUdpHandler', handler_with: { host: '127.0.0.1', port } } });
        travelTo(new Date('2026-12-04T10:00:00Z'));
        new LogManager().channel('papertrail').warning('Backup late', { id: 3 });
        const line = await got;
        server.close();
        expect(line).toBe(`<12>1 2026-12-04T10:00:00+00:00 ${os.hostname()} php ${process.pid} - - testing.WARNING: Backup late {"id":3} []`);
        expect(new SyslogUdpWriter('h', 1).lines('error', 'a\nb', {})).toHaveLength(2);
    });
});
