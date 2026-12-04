/** resources/js/components/updates/PackagesTable.vue */
import { ChevronDown, ChevronRight, CircleArrowUp, Lock, RotateCw, ShieldAlert } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { MouseEvent } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import LogoStack from '@/ui/components/dash/LogoStack';
import TintBadge from '@/ui/components/summary/TintBadge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { brandMark } from '@/ui/lib/brandLogos';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { machineOnline, severityDot, severityLabel } from './updates';
import type { UpdatesMachine, UpdatesPackage } from './updates';

const SHOWN = 3;

const stop = (event: MouseEvent) => event.stopPropagation();

function machineCount(count: number): string {
    return count === 1 ? trans('1 machine') : trans(':count machines', { count: String(count) });
}

function cveCount(count: number): string {
    return count === 1 ? trans('1 CVE') : trans(':count CVEs', { count: String(count) });
}

function epss(value: number | null): string | null {
    if (value === null) return null;

    return trans(':value% chance of use in 30 days', { value: (value * 100).toFixed(value < 0.1 ? 1 : 0) });
}

const machineHref = (id: number) => workspacePath(`/machines/${id}`);

export default function PackagesTable({
    packages,
    machines,
    canManage,
    selected,
    onSelectedChange,
    className,
}: {
    packages: UpdatesPackage[];
    machines: UpdatesMachine[];
    canManage: boolean;
    selected: string[];
    onSelectedChange: (selected: string[]) => void;
    className?: string;
}) {
    const byId = new Map(machines.map((machine) => [machine.id, machine]));

    const [expanded, setExpanded] = useState<string[]>([]);
    const [showAll, setShowAll] = useState<string[]>([]);

    function toggle(name: string): void {
        setExpanded((current) => (current.includes(name) ? current.filter((n) => n !== name) : [...current, name]));
    }

    function pick(name: string, on: boolean): void {
        onSelectedChange(on ? [...new Set([...selected, name])] : selected.filter((n) => n !== name));
    }

    const pickable = packages.filter((p) => p.machineIds.length || p.heldOn.length);
    const allPicked = pickable.length > 0 && pickable.every((p) => selected.includes(p.name));
    const somePicked = !allPicked && pickable.some((p) => selected.includes(p.name));

    function pickAll(on: boolean): void {
        onSelectedChange(on ? pickable.map((p) => p.name) : []);
    }

    function distro(pkg: UpdatesPackage): string {
        const os = byId.get(pkg.machineIds[0] ?? pkg.heldOn[0])?.os ?? '';

        return /debian/i.test(os) ? 'debian' : /ubuntu/i.test(os) ? 'ubuntu' : 'linux';
    }

    function logo(pkg: UpdatesPackage): string {
        return brandMark(pkg.name) ? pkg.name : distro(pkg);
    }

    function providers(pkg: UpdatesPackage): string[] {
        return [...new Set(pkg.machineIds.map((id) => byId.get(id)?.provider).filter((p): p is string => !!p))];
    }

    function rows(pkg: UpdatesPackage) {
        const ids = [...new Set([...pkg.machineIds, ...pkg.heldOn])];
        const list = ids.map((id) => {
            const machine = byId.get(id);
            const on = pkg.on.find((row) => row.id === id);

            return {
                id,
                name: machine?.name ?? `#${id}`,
                provider: machine?.provider ?? null,
                online: machine ? machineOnline(machine) : false,
                installed: on?.installed ?? null,
                candidate: on?.candidate ?? null,
                held: pkg.heldOn.includes(id),
            };
        });

        return showAll.includes(pkg.name) ? list : list.slice(0, SHOWN);
    }

    function hidden(pkg: UpdatesPackage): number {
        if (showAll.includes(pkg.name)) return 0;

        return Math.max(0, new Set([...pkg.machineIds, ...pkg.heldOn]).size - SHOWN);
    }

    function heldNote(pkg: UpdatesPackage): string {
        return pkg.heldOn.length === 1
            ? trans('Held on :name', { name: byId.get(pkg.heldOn[0])?.name ?? '' })
            : trans('Held on :count machines', { count: String(pkg.heldOn.length) });
    }

    return (
        <DashTable
            className={className}
            head={
                <>
                    <DashTh
                        icon="package-fill"
                        width={250}
                        first
                        lead={canManage ? <DashCheckbox value={allPicked} indeterminate={somePicked} label={trans('Select all packages')} onValueChange={pickAll} /> : undefined}
                    >
                        {trans('Package')}
                    </DashTh>
                    <DashTh icon="table-fill" width={116}>
                        {trans('Kind')}
                    </DashTh>
                    <DashTh icon="update-fill" width={206}>
                        {trans('New version')}
                    </DashTh>
                    <DashTh icon="machines-fill" width={196}>
                        {trans('Machines')}
                    </DashTh>
                    <DashTh icon="monitors-fill" width={194}>
                        {trans('Fixes')}
                    </DashTh>
                    <DashTh icon="activity-fill" fill className="border-r-0!">
                        {trans('Notes')}
                    </DashTh>
                </>
            }
        >
            {packages.map((pkg) => {
                const isOpen = expanded.includes(pkg.name);
                const Chevron = isOpen ? ChevronDown : ChevronRight;
                const more = isOpen ? hidden(pkg) : 0;

                return (
                    <Fragment key={pkg.name}>
                        <DashTr
                            clickable
                            className={cn(selected.includes(pkg.name) && 'bg-[rgb(59_156_255/0.06)]')}
                            aria-selected={selected.includes(pkg.name) || undefined}
                            aria-expanded={isOpen}
                            onClick={() => toggle(pkg.name)}
                        >
                            <DashTd
                                first
                                lead={
                                    canManage ? (
                                        <DashCheckbox value={selected.includes(pkg.name)} label={trans('Select :name', { name: pkg.name })} onValueChange={(on) => pick(pkg.name, on)} />
                                    ) : undefined
                                }
                            >
                                <span className="flex min-w-0 items-center gap-2">
                                    <BrandLogo name={logo(pkg)} />
                                    <span className="max-w-[150px] truncate font-medium tracking-[-0.01em] text-fg-primary" title={pkg.name}>
                                        {pkg.name}
                                    </span>
                                </span>
                                <Chevron className="ml-auto size-3.5 shrink-0 text-fg-muted" strokeWidth={2} aria-hidden="true" />
                            </DashTd>
                            <DashTd>
                                {pkg.security ? <TintBadge tone="red" icon={ShieldAlert} label={trans('Security')} /> : <TintBadge tone="grey" icon={CircleArrowUp} label={trans('Update')} />}
                            </DashTd>
                            <DashTd>
                                {pkg.versions.length ? (
                                    <span className="max-w-[164px] truncate font-ui-mono text-[12px]/4 text-fg-secondary" title={pkg.versions[0].version}>
                                        {pkg.versions[0].version}
                                    </span>
                                ) : null}
                                {pkg.versions.length > 1 ? (
                                    <span
                                        className="shrink-0 font-ui-mono text-[11.5px]/4 text-fg-faint"
                                        title={pkg.versions.map((v) => `${v.version} (${v.os ?? v.release})`).join('\n')}
                                    >
                                        +{pkg.versions.length - 1}
                                    </span>
                                ) : null}
                                {!pkg.versions.length ? <span className="text-[13px]/5 text-fg-faint">{trans('Nothing waiting')}</span> : null}
                            </DashTd>
                            <DashTd>
                                <LogoStack names={providers(pkg)} />
                                <span className="font-medium tracking-[-0.01em]">{machineCount(pkg.machineIds.length)}</span>
                            </DashTd>
                            <DashTd>
                                {pkg.fixes ? (
                                    <>
                                        <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: severityDot[pkg.fixes.severity] }} aria-hidden="true" />
                                        <span className="font-medium tracking-[-0.01em] text-fg-primary">{severityLabel(pkg.fixes.severity)}</span>
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <button
                                                    type="button"
                                                    className="cursor-pointer rounded-[4px] text-fg-tertiary underline decoration-transparent underline-offset-2 transition-colors hover:text-fg-secondary hover:decoration-current focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                    onClick={stop}
                                                >
                                                    {cveCount(pkg.fixes.count)}
                                                </button>
                                            </DropdownMenuTrigger>
                                            {/* A portal still bubbles React events to the row: stop them here. */}
                                            <DropdownMenuContent align="start" className="w-80 font-ui" onClick={stop}>
                                                <DropdownMenuLabel className="text-[12px] font-medium text-fg-muted">{trans('Fixed by updating :name', { name: pkg.name })}</DropdownMenuLabel>
                                                {pkg.fixes.cves.map((cve) => (
                                                    <DropdownMenuItem key={cve.cve} asChild>
                                                        <a href={cve.url} target="_blank" rel="noopener" className="flex flex-col items-start gap-0.5">
                                                            <span className="flex w-full items-center gap-2">
                                                                <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: severityDot[cve.severity] }} />
                                                                <span className="font-ui-mono text-[12px] text-fg-primary">{cve.cve}</span>
                                                                <span className="text-[12px] text-fg-tertiary">
                                                                    {cve.cvss ? `${severityLabel(cve.severity)} ${cve.cvss.toFixed(1)}` : severityLabel(cve.severity)}
                                                                </span>
                                                                {cve.exploited ? (
                                                                    <span className="ml-auto rounded-[4px] bg-[color-mix(in_srgb,var(--dash-down)_14%,transparent)] px-[5px] text-[11px]/[18px] font-medium text-status-down">
                                                                        {trans('Exploited')}
                                                                    </span>
                                                                ) : null}
                                                            </span>
                                                            {cve.title ? <span className="line-clamp-2 pl-3.5 text-[12px]/4 text-fg-secondary">{cve.title}</span> : null}
                                                            {epss(cve.epss) ? <span className="pl-3.5 text-[11.5px]/4 text-fg-muted">{epss(cve.epss)}</span> : null}
                                                        </a>
                                                    </DropdownMenuItem>
                                                ))}
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                        {pkg.fixes.exploited ? (
                                            <span
                                                className="flex h-[18px] shrink-0 items-center rounded-[4px] bg-[color-mix(in_srgb,var(--dash-down)_14%,transparent)] px-[5px] text-[11px]/[14px] font-medium tracking-[-0.01em] text-status-down"
                                                title={trans('On CISA’s list of vulnerabilities attackers are using now')}
                                            >
                                                {trans('Exploited')}
                                            </span>
                                        ) : null}
                                    </>
                                ) : (
                                    <span className="font-medium text-fg-faint">–</span>
                                )}
                            </DashTd>
                            <DashTd className="border-r-0!">
                                {pkg.restartAfterInstall ? (
                                    <span className="flex min-w-0 items-center gap-2" title={trans('Updates to this package usually take effect only after the machine restarts.')}>
                                        <RotateCw className="size-[13px] shrink-0 text-fg-tertiary" strokeWidth={2.2} aria-hidden="true" />
                                        <span className="truncate font-medium tracking-[-0.01em] text-fg-tertiary">{trans('Restart after install')}</span>
                                    </span>
                                ) : pkg.heldOn.length ? (
                                    <>
                                        <Lock className="size-[13px] shrink-0 text-fg-tertiary" strokeWidth={2.2} aria-hidden="true" />
                                        <span className="font-medium tracking-[-0.01em] text-fg-tertiary">{heldNote(pkg)}</span>
                                    </>
                                ) : (
                                    <span className="font-medium text-fg-faint">–</span>
                                )}
                            </DashTd>
                        </DashTr>

                        {isOpen
                            ? rows(pkg).map((row) => (
                                  <tr key={`${pkg.name}-${row.id}`} className="bg-surface-card-footer">
                                      <DashTd height={36} className="[&>div]:pl-[47px]!">
                                          <span className="flex min-w-0 items-center gap-3">
                                              <BrandLogo name={row.provider} size={14} />
                                              <Link
                                                  href={machineHref(row.id)}
                                                  className="truncate font-medium tracking-[-0.01em] text-fg-secondary hover:text-fg-primary hover:underline hover:underline-offset-2"
                                              >
                                                  {row.name}
                                              </Link>
                                              {row.provider ? <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{row.provider}</span> : null}
                                          </span>
                                      </DashTd>
                                      <DashTd height={36} />
                                      <DashTd height={36}>
                                          {row.installed ? (
                                              <span className="max-w-[180px] truncate font-ui-mono text-[12px]/4 text-fg-faint">
                                                  {row.candidate && pkg.versions.length > 1 && row.candidate !== pkg.versions[0].version
                                                      ? trans('from :from to :to', { from: row.installed, to: row.candidate })
                                                      : trans('from :version', { version: row.installed })}
                                              </span>
                                          ) : null}
                                      </DashTd>
                                      <DashTd height={36}>
                                          <span className={cn('size-1.5 shrink-0 rounded-full', row.online ? 'bg-status-live' : 'bg-fg-muted')} aria-hidden="true" />
                                          <span className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{row.online ? trans('Online') : trans('Offline')}</span>
                                      </DashTd>
                                      <DashTd height={36} />
                                      <DashTd height={36} className="border-r-0!">
                                          {row.held ? (
                                              <span className="flex items-center gap-1.5 text-[12px]/4 text-fg-tertiary">
                                                  <Lock className="size-3" strokeWidth={2.2} aria-hidden="true" />
                                                  {trans('Held')}
                                              </span>
                                          ) : null}
                                      </DashTd>
                                  </tr>
                              ))
                            : null}
                        {more ? (
                            <tr className="bg-surface-card-footer">
                                <DashTd height={32} className="[&>div]:pl-[47px]!">
                                    <button
                                        type="button"
                                        className="cursor-pointer text-[12px]/4 font-medium tracking-[-0.005em] text-fg-tertiary hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                        onClick={() => setShowAll((current) => [...current, pkg.name])}
                                    >
                                        {more === 1 ? trans('1 more machine') : trans(':count more machines', { count: String(more) })}
                                    </button>
                                </DashTd>
                                <DashTd height={32} />
                                <DashTd height={32} />
                                <DashTd height={32} />
                                <DashTd height={32} />
                                <DashTd height={32} className="border-r-0!" />
                            </tr>
                        ) : null}
                    </Fragment>
                );
            })}
        </DashTable>
    );
}
