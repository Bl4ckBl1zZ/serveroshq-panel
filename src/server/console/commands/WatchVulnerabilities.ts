/**
 * app/Console/Commands/WatchVulnerabilities.php: `security:cves`, every 15 minutes. Reads CISA's
 * exploited list (when it's changed) and NVD's newly published critical CVEs, matches the
 * updates waiting on connected machines against OSV, fills in scores from NVD and EPSS, then
 * emails and posts to the workspaces affected, and posts the notable ones to the Discord feed.
 * A feed that's down is logged and skipped; the rest still runs.
 */
import { sql } from 'kysely';
import { Command, type CommandContext } from '@/server/console/Command';
import { ConnectionException, RequestException } from '@/server/httpClient/exceptions';
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { Log, report } from '@/server/log';
import { Machine } from '@/server/models/Machine';
import { Vulnerability } from '@/server/models/Vulnerability';
import { Feeds } from '@/server/support/Security/Feeds';
import { SecurityDiscord } from '@/server/support/Security/SecurityDiscord';
import { filled, Vulnerabilities } from '@/server/support/Security/Vulnerabilities';
import { VulnerabilityAlerts } from '@/server/support/Security/VulnerabilityAlerts';
import { VulnerabilityScanner } from '@/server/support/Security/VulnerabilityScanner';

export const signature = `security:cves
        {--machine= : Scan this machine (its id) now, whether it’s due or not}
        {--no-send : Find and record, but email, post and announce nothing}`;

export const description = 'Check connected machines for known vulnerabilities (CVEs) and tell the workspaces affected';

export async function handle(cmd: CommandContext): Promise<number> {
    const feeds = Feeds.make();
    const scanner = new VulnerabilityScanner(feeds);
    const alerts = VulnerabilityAlerts.make();
    const discord = SecurityDiscord.make();
    const machineOption = cmd.option('machine');

    if (!config('security.cves.enabled') && !machineOption) return Command.SUCCESS;

    await step(cmd, 'CISA exploited list', () => kev(feeds));
    await step(cmd, 'NVD critical', () => nvdCritical(feeds));

    const machines = machineOption
        ? await Machine.query()
              .whereKey(Number.parseInt(String(machineOption), 10) || 0)
              .get()
        : await VulnerabilityScanner.due();
    await step(cmd, 'scan', async () => (machines.length === 0 ? 'no machines due' : `${await scanner.scan(machines)} new findings on ${machines.length} machines`));

    await step(cmd, 'NVD scores', () => nvdScores(feeds));
    await step(cmd, 'EPSS', () => epss(feeds));

    if (!cmd.option('no-send')) {
        await step(cmd, 'alerts', async () => `${await alerts.send()} workspaces told`);
        await step(cmd, 'Discord', async () => (discord.configured() ? `${await discord.announce()} posted` : 'no webhook set'));
    }

    return Command.SUCCESS;
}

/** CISA's catalog: hourly, and only read in full when it's changed. */
async function kev(feeds: Feeds): Promise<string> {
    if (await Cache.has('security:kev:checked')) return 'checked recently';
    const catalog = await feeds.kev();
    await Cache.put('security:kev:checked', true, now().addHour());
    if (catalog === null) return 'unchanged';

    const map: Record<string, { since: unknown; ransomware: unknown }> = {};
    for (const entry of catalog) map[String(entry.cve)] = { since: entry.exploited_since, ransomware: entry.ransomware };
    await Cache.forever('security:kev', map as never);

    // Ones we know that it's newly listed, and anything added lately (for the feed).
    const known = new Set<string>();
    const keys = Object.keys(map);
    for (let i = 0; i < keys.length; i += 500) {
        for (const cve of await Vulnerability.query()
            .whereIn('cve', keys.slice(i, i + 500))
            .where('exploited', false)
            .pluck<string>('cve')) {
            known.add(String(cve));
        }
    }
    const recent = now().subDays(3).startOfDay();
    let marked = 0;
    for (const entry of catalog) {
        if (known.has(String(entry.cve)) || (entry.exploited_since !== null && entry.exploited_since !== undefined && Carbon.parse(entry.exploited_since as string).gte(recent))) {
            await Vulnerabilities.record(entry);
            marked++;
        }
    }

    return `${catalog.length} listed, ${marked} new to us`;
}

/** Critical CVEs NVD published since the last run, kept when they're about server software. */
async function nvdCritical(feeds: Feeds): Promise<string> {
    let from = Carbon.parse(String((await Cache.get('security:nvd:cursor')) ?? now().subDay().toIso8601String()));
    const to = now();
    // NVD takes at most 120 days; a week is plenty to catch up after an outage.
    if (from.lt(to.copy().subWeek())) from = to.copy().subWeek();

    let kept = 0;
    const rows = await feeds.nvdCritical(from, to);
    for (const entry of rows) {
        if (Vulnerabilities.watched(entry.products as unknown[] | null)) {
            await (await Vulnerabilities.record(entry)).forceFill({ nvd_checked_at: now() }).saveQuietly();
            kept++;
        }
    }
    await Cache.forever('security:nvd:cursor', to.toIso8601String());

    return `${rows.length} published, ${kept} about server software`;
}

/** NVD's score and description for CVEs found on machines that don't have them yet. */
async function nvdScores(feeds: Feeds): Promise<string> {
    const limit = filled(config('services.nvd.key')) ? 40 : 4;
    const list = await Vulnerability.query()
        .whereNull('nvd_checked_at')
        .where('cve', 'like', 'CVE-%')
        .where((q) => q.whereHas('findings', (f) => f.whereNull('resolved_at')).orWhereHas('imageFindings', (f) => f.whereNull('resolved_at')))
        // Unrated first: their alerts wait for this.
        .orderByRaw(sql`case when severity = 'unknown' then 0 else 1 end`)
        .orderByDesc('id')
        .limit(limit)
        .get();

    for (const vulnerability of list) {
        const entry = await feeds.nvdCve(vulnerability.cve);
        if (entry !== null) await Vulnerabilities.record(entry);
        await Vulnerability.query().whereKey(vulnerability.id).update({ nvd_checked_at: now() });
    }

    return `${list.length} looked up`;
}

/** EPSS for open findings and the feed's candidates, once a day each. */
async function epss(feeds: Feeds): Promise<string> {
    const list = await Vulnerability.query()
        .where('cve', 'like', 'CVE-%')
        .where((q) => q.whereNull('epss_checked_at').orWhere('epss_checked_at', '<', now().subDay()))
        .where((q) =>
            q
                .whereHas('findings', (f) => f.whereNull('resolved_at'))
                .orWhereHas('imageFindings', (f) => f.whereNull('resolved_at'))
                .orWhereNull('announced_at'),
        )
        .limit(500)
        .get();
    if (list.length === 0) return 'nothing due';

    const scores = await feeds.epss(list.map((v) => v.cve).filter((cve) => typeof cve === 'string'));
    for (const v of list) {
        await Vulnerability.query()
            .whereKey(v.id)
            .update({ epss: scores[v.cve] ?? null, epss_checked_at: now() });
    }

    return `${Object.keys(scores).length} scored`;
}

/** One step, its outcome on a line; the rest carry on if it fails. A feed that's down is only logged. */
async function step(cmd: CommandContext, name: string, run: () => Promise<string>): Promise<void> {
    try {
        cmd.line(`${name}: ${await run()}`);
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (feedDown(e)) {
            Log.warning('CVE watcher: a feed is unavailable', { step: name, error: Str.limit(message, 200) });
        } else {
            report(e);
        }
        cmd.warn(`${name} failed: ${Str.limit(message, 200)}`);
    }
}

function feedDown(e: unknown): boolean {
    return e instanceof ConnectionException || (e instanceof RequestException && (e.response.serverError() || e.response.status() === 429));
}
