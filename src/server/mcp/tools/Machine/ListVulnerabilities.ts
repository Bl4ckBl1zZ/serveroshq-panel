/** App\Mcp\Tools\Machine\ListVulnerabilities (app/Mcp/Tools/Machine/ListVulnerabilities.php). */
import type { Machine } from '@/server/models/Machine';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import { Vulnerability } from '@/server/models/Vulnerability';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';
const ORDER: Record<string, number> = Object.fromEntries(Vulnerability.SEVERITIES.map((severity, i) => [severity, i]));

export class ListVulnerabilities extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ListVulnerabilities';

    name(): string {
        return "list_vulnerabilities";
    }

    title(): string {
        return "List known vulnerabilities on machines";
    }

    description(): string {
        return "Lists known vulnerabilities (CVEs) on the workspace’s machines that an OS update already waiting on them fixes. ServerOS checks every connected machine’s waiting updates against Ubuntu, Debian, AlmaLinux and Rocky’s security trackers (through OSV), CISA’s Known Exploited Vulnerabilities list, NVD and EPSS around the clock, after each updates check and at least twice a day. One entry per CVE, worst first (being exploited, then by severity): its title, severity (critical, high, medium, low or unknown) and CVSS score, EPSS (the chance it’s exploited in the next 30 days, 0 to 1), whether it’s exploited (and since when), the distro advisories, a link, and each machine it’s on with the package (source package, and the installed packages it covers), the version installed and the waiting version that fixes it. Installing updates (install_updates, or a package rollout) fixes them; the next check marks them resolved. Filter with machine (id or name), severity (this or worse), exploited (only ones being exploited), cve (one CVE id) and status (open, the default; resolved; or all). Also a summary. Up to limit CVEs (default 50) from offset.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "Only vulnerabilities on this machine: its id or name.", "maxLength": 120}, "severity": {"type": "string", "description": "Only this severity or worse.", "enum": ["critical", "high", "medium", "low"]}, "exploited": {"type": "boolean", "description": "Only ones on CISA’s Known Exploited Vulnerabilities list."}, "cve": {"type": "string", "description": "Only this CVE, like CVE-2026-1234.", "maxLength": 80}, "status": {"type": "string", "description": "open (the default): not fixed yet; resolved: fixed since; all.", "enum": ["open", "resolved", "all"]}, "limit": {"type": "integer", "description": "How many CVEs to return (1–200, default 50).", "minimum": 1, "maximum": 200}, "offset": {"type": "integer", "description": "How many to skip, for the next page (default 0).", "minimum": 0}}, "additionalProperties": false} as JsonSchema;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, {
            machine: ['sometimes', 'nullable', ServerWork.reference()],
            severity: ['sometimes', 'nullable', 'in:critical,high,medium,low'],
            exploited: ['sometimes', 'boolean'],
            cve: ['sometimes', 'nullable', 'string', 'max:80'],
            status: ['sometimes', 'nullable', 'in:open,resolved,all'],
            limit: ['sometimes', 'integer', 'min:1', 'max:200'],
            offset: ['sometimes', 'integer', 'min:0'],
        });

        let machines: Machine[] = await context.workspace.machines().whereNotNull('uid').orderBy('name').get();
        if (filled(data.machine)) {
            const only = await context.machine(data.machine);
            machines = machines.filter((m) => m.id === only.id);
        }
        const names = new Map(machines.map((m) => [m.id, m.name]));
        const status = String(data.status ?? 'open');

        const query = () =>
            MachineVulnerability.query()
                .whereIn(
                    'machine_id',
                    machines.map((m) => m.id),
                )
                .with('vulnerability');
        // The summary needs only the open findings; resolved ones are loaded only when asked for.
        const open = await query().whereNull('resolved_at').get();
        const listed = status === 'open' ? open : status === 'resolved' ? await query().whereNotNull('resolved_at').get() : await query().get();
        const vulnerabilityOf = new Map<number, Vulnerability>();
        for (const finding of [...open, ...listed]) {
            if (!vulnerabilityOf.has(finding.id)) vulnerabilityOf.set(finding.id, (await finding.related<Vulnerability>('vulnerability'))!);
        }
        const v = (f: MachineVulnerability) => vulnerabilityOf.get(f.id)!;
        const findings = listed
            .filter((f) => !bool(data.exploited ?? false) || v(f).exploited)
            .filter((f) => !filled(data.cve) || v(f).cve.toLowerCase() === String(data.cve).trim().toLowerCase())
            .filter((f) => !filled(data.severity) || (ORDER[v(f).severity] ?? 9) <= ORDER[String(data.severity)]);

        const grouped = new Map<number, { vulnerability: Vulnerability; findings: MachineVulnerability[] }>();
        for (const f of findings) {
            if (!grouped.has(f.vulnerability_id)) grouped.set(f.vulnerability_id, { vulnerability: v(f), findings: [] });
            grouped.get(f.vulnerability_id)!.findings.push(f);
        }
        const byCve = [...grouped.values()].sort(
            (a, b) =>
                a.vulnerability.rank() - b.vulnerability.rank() ||
                -(a.vulnerability.cvss ?? 0) - -(b.vulnerability.cvss ?? 0) ||
                (a.vulnerability.cve < b.vulnerability.cve ? -1 : a.vulnerability.cve > b.vulnerability.cve ? 1 : 0),
        );

        const offset = Math.trunc(Number(data.offset ?? 0));
        const page = byCve.slice(offset, offset + Math.trunc(Number(data.limit ?? 50)));
        const openVulns = [...new Map(open.map((f) => [v(f).id, v(f)])).values()];
        let lastScan: Machine['vulns_scanned_at'] = null;
        for (const m of machines) {
            if (m.vulns_scanned_at !== null && m.vulns_scanned_at !== undefined && (lastScan === null || m.vulns_scanned_at.greaterThan(lastScan))) lastScan = m.vulns_scanned_at;
        }

        return {
            summary: {
                open: openVulns.length,
                critical: openVulns.filter((x) => x.severity === 'critical').length,
                high: openVulns.filter((x) => x.severity === 'high').length,
                exploited: openVulns.filter((x) => x.exploited === true).length,
                machinesAffected: new Set(open.map((f) => f.machine_id)).size,
                machines: machines.length,
                lastScan: lastScan?.toIso8601String() ?? null,
                neverScanned: machines.filter((m) => m.vulns_scanned_at === null || m.vulns_scanned_at === undefined).length,
            },
            total: byCve.length,
            count: page.length,
            offset,
            more: offset + page.length < byCve.length,
            vulnerabilities: page.map((g) => ({
                ...ListVulnerabilities.present(g.vulnerability),
                machines: [...g.findings]
                    .sort((a, b) => {
                        const x = names.get(a.machine_id) ?? '';
                        const y = names.get(b.machine_id) ?? '';
                        return x < y ? -1 : x > y ? 1 : 0;
                    })
                    .map((f) => ({
                        id: f.machine_id,
                        name: names.get(f.machine_id) ?? null,
                        package: f.source,
                        packages: f.packages,
                        installed: f.installed,
                        fixedBy: f.fixed_by,
                        detectedAt: f.detected_at.toIso8601String(),
                        resolvedAt: f.resolved_at?.toIso8601String() ?? null,
                    })),
            })),
            url: context.url('/updates'),
        };
    }

    static present(v: Vulnerability): Record<string, unknown> {
        return {
            cve: v.cve,
            title: v.title,
            summary: v.summary,
            severity: v.severity,
            cvss: v.cvss,
            epss: v.epss,
            exploited: v.exploited,
            exploitedSince: v.exploited_since?.toDateString() ?? null,
            ransomware: v.ransomware,
            publishedAt: v.published_at?.toIso8601String() ?? null,
            advisories: v.advisories ?? [],
            sources: v.sources ?? [],
            url: v.url(),
        };
    }
}
