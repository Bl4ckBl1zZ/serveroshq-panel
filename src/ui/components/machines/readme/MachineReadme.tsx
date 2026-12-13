import { useEffect, useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import type { MachineExternals } from '@/ui/components/externalServices/externalServices';
import LinkExternalDialog from '@/ui/components/externalServices/LinkExternalDialog';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import ArrowUpCircleFill from '@/ui/components/machines/readme/ArrowUpCircleFill';
import ReadmeText from '@/ui/components/machines/readme/ReadmeText';
import ReadmeWiring from '@/ui/components/machines/readme/ReadmeWiring';
import type { MachineReadmeData, ReadmeRisk, ReadmeService } from '@/ui/components/machines/readme/readme';
import { useAssistant } from '@/ui/composables/useAssistant';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import codeRoutes from '@/ui/routes/workspace/code';
import readmeRoutes from '@/ui/routes/workspace/machines/readme';

type Props = {
    readme: MachineReadmeData | undefined;
    /** The machine's external services, for the wiring's Link dialog. */
    externals?: MachineExternals;
    machineId: number;
    machineName: string;
    workspaceSlug: string;
    canManage: boolean;
    onUpdates?: () => void;
    className?: string;
};

const SECTIONS = [
    { id: 'readme-wiring', label: () => trans('How it’s wired') },
    { id: 'readme-services', label: () => trans('What runs here') },
    { id: 'readme-data', label: () => trans('Where data lives') },
    { id: 'readme-risks', label: () => trans('What’s risky') },
    { id: 'readme-good', label: () => trans('Looks good') },
] as const;

const howLabels: Record<string, () => string> = {
    system: () => trans('System'),
    docker: () => trans('Docker'),
    pm2: () => 'PM2',
    supervisor: () => 'Supervisor',
    screen: () => 'screen',
    cron: () => 'cron',
    manual: () => trans('By hand'),
    other: () => trans('Other'),
};

function how(service: ReadmeService): string {
    if (service.how.startsWith('site:')) {
        const server = service.how.slice(5);

        return server === 'apache' ? 'Apache' : server === 'caddy' ? 'Caddy' : server === 'traefik' ? 'Traefik' : server;
    }

    return (howLabels[service.how] ?? howLabels.other)();
}

const riskDot: Record<ReadmeRisk['severity'], string> = {
    urgent: 'bg-status-down',
    fix: 'bg-[#f5a833]',
    notice: 'bg-[#737373]',
};

const dataDot: Record<string, string> = {
    good: 'bg-status-live',
    bad: 'bg-status-down',
    warn: 'bg-[#f5a833]',
    none: 'bg-[#737373]',
};

export default function MachineReadme({ readme, externals, machineId, machineName, workspaceSlug, canManage, onUpdates, className }: Props) {
    const facts = readme?.facts ?? null;
    const words = readme?.words ?? null;
    const writing = readme?.writing ?? false;
    const [requested, setRequested] = useState(false);
    const [committing, setCommitting] = useState(false);
    const [question, setQuestion] = useState('');
    const [linkOpen, setLinkOpen] = useState(false);
    const [active, setActive] = useState<string>(SECTIONS[0].id);
    // Re-renders every 30 seconds so "updated :ago" stays fresh.
    const [, setNow] = useState(0);

    const label = (() => {
        const machine = facts?.machine;
        if (!machine) return machineName;

        return [machine.name, [machine.provider, machine.plan].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
    })();

    const written = (() => {
        if (writing) return trans('ServerOS is writing this from what’s running now');
        const at = readme?.generatedAt;

        return at
            ? trans('Written by ServerOS from what’s running now · updated :ago', {
                  ago: timeAgo(at),
              })
            : trans('Written by ServerOS from what’s running now');
    })();

    const about = (() => {
        const name = machineName;
        if (writing) return trans('ServerOS is reading :name’s processes, ports, config files and disks, and writing this in plain English.', { name });
        switch (readme?.reason) {
            case 'no_model':
                return trans(
                    'ServerOS read :name’s processes, ports, config files and disks. There’s no AI model on this panel, so it wrote the words itself. Add a key in Settings › AI and MCP for plainer English.',
                    { name },
                );
            case 'quota':
                return trans(
                    'ServerOS read :name’s processes, ports, config files and disks. This hour’s Ask AI messages were used up, so it wrote the words itself. It tries again when something changes.',
                    { name },
                );
            case 'error':
                return trans(
                    'ServerOS read :name’s processes, ports, config files and disks, but couldn’t get an answer from the AI model, so it wrote the words itself.',
                    { name },
                );
            case 'rejected':
                return trans(
                    'ServerOS read :name’s processes, ports, config files and disks. The AI model’s answer didn’t match the facts, so ServerOS wrote the words itself.',
                    { name },
                );
            case 'slow':
                return trans(
                    'ServerOS read :name’s processes, ports, config files and disks. The AI model is taking a while, so these are ServerOS’s own words for now.',
                    { name },
                );
            default:
                return trans(
                    'ServerOS read :name’s processes, ports, config files and disks, and wrote this in plain English. It updates itself when something changes.',
                    { name },
                );
        }
    })();

    const services: ReadmeService[] = facts?.services ?? [];

    const risks: ReadmeRisk[] = facts?.risks ?? [];
    const riskMeta = (() => {
        const urgent = risks.filter((risk) => risk.severity === 'urgent').length;
        const rest = risks.length - urgent;
        const parts = [];
        if (urgent) parts.push(trans(':count urgent', { count: String(urgent) }));
        if (rest) parts.push(trans(':count to fix', { count: String(rest) }));

        return parts.join(', ');
    })();

    const placeholder = (() => {
        const f = facts;
        if (!f) return trans('What runs on :name?', { name: machineName });
        const dep = f.wiring.deps[0];
        const app = dep ? f.wiring.apps.find((item) => dep.from.includes(item.id)) : undefined;
        if (dep && app)
            return trans('Why does :app need :dep?', {
                app: app.name,
                dep: dep.name,
            });
        const first = f.services.find((service) => service.kind !== 'site');
        if (first) return trans('What does :name do here?', { name: first.name });

        return trans('What runs on :name?', { name: machineName });
    })();

    const assistant = useAssistant();

    function ask(): void {
        const text = question.trim() || placeholder;
        void assistant.askAbout(text, () => setQuestion((current) => current === question ? '' : current));
    }

    function askRisk(risk: ReadmeRisk): void {
        if (risk.ask) void assistant.askAbout(risk.ask);
    }

    function writeAgain(): void {
        if (requested) return;
        setRequested(true);
        router.post(
            onWorkspace(
                readmeRoutes.write({
                    workspace: workspaceSlug,
                    machine: machineId,
                }),
            ).url,
            {},
            {
                preserveScroll: true,
                preserveState: true,
                only: ['readme', 'flash'],
                onFinish: () => setRequested(false),
            },
        );
    }

    function commit(): void {
        if (committing) return;
        setCommitting(true);
        router.post(
            onWorkspace(
                readmeRoutes.github({
                    workspace: workspaceSlug,
                    machine: machineId,
                }),
            ).url,
            {},
            {
                preserveScroll: true,
                preserveState: true,
                only: ['readme', 'flash'],
                onFinish: () => setCommitting(false),
            },
        );
    }

    async function copy(): Promise<void> {
        const markdown = readme?.markdown;
        if (!markdown) {
            toast.info(trans('The readme is still being written.'));
            return;
        }
        try {
            await navigator.clipboard.writeText(markdown);
            toast.success(trans('Copied the readme as Markdown.'));
        } catch {
            toast.error(trans('Couldn’t copy it. Your browser didn’t allow it.'));
        }
    }

    const codeUrl = onWorkspace(codeRoutes.index(workspaceSlug)).url;

    function jump(id: string): void {
        document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setActive(id);
    }

    function onRisk(risk: ReadmeRisk): void {
        if (risk.kind === 'updates' && canManage) {
            onUpdates?.();
            return;
        }
        if (risk.href) router.visit(risk.href);
    }

    const missing = readme === undefined;
    useEffect(() => {
        if (missing) {
            router.reload({ only: ['readme'] });
            return;
        }
        if (!writing) return;
        const poll = setInterval(() => {
            if (document.visibilityState === 'visible') router.reload({ only: ['readme'] });
        }, 2500);

        return () => clearInterval(poll);
    }, [missing, writing]);

    useEffect(() => {
        const clock = setInterval(() => setNow(Date.now()), 30_000);

        return () => clearInterval(clock);
    }, []);

    const spy = useRef<IntersectionObserver | null>(null);
    useEffect(() => {
        if (typeof IntersectionObserver === 'undefined') return;
        spy.current = new IntersectionObserver(
            (entries) => {
                const seen = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
                if (seen) setActive(seen.target.id);
            },
            { rootMargin: '-10% 0px -70% 0px' },
        );

        return () => spy.current?.disconnect();
    }, []);

    useEffect(() => {
        const observer = spy.current;
        if (!observer) return;
        observer.disconnect();
        const frame = requestAnimationFrame(() => {
            for (const section of SECTIONS) {
                const el = document.getElementById(section.id);
                if (el) observer.observe(el);
            }
        });

        return () => cancelAnimationFrame(frame);
    }, [facts]);

    const linkTitle = readme?.repository && !readme.canCommit ? trans('You need permission to manage machines to add it.') : undefined;

    return (
        <div className={cn('flex min-h-full max-xl:flex-col', className)}>
            <div className="flex min-w-0 grow flex-col gap-9 px-10 pt-7 pb-12 max-sm:px-4">
                {readme && !readme.scanned ? (
                    <div className="text-[13px]/5 text-fg-muted">
                        {trans('ServerOS writes this readme after its first look around :name. It shows up here once the daemon reports what’s running.', { name: machineName })}
                    </div>
                ) : facts ? (
                    <>
                        <section className="flex flex-col gap-3.5" aria-label={trans('Readme')}>
                            <p className="flex items-center gap-[7px] text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                <FilledIcon name="sparkle-fill" size={13} />
                                {written}
                            </p>
                            {words ? (
                                <p className="text-[16px]/[27px] text-fg-secondary">
                                    <ReadmeText text={words.intro} />
                                </p>
                            ) : (
                                <p className="animate-pulse text-[16px]/[27px] text-fg-faint">{trans('Writing…')}</p>
                            )}
                        </section>

                        <DashTray
                            id="readme-wiring"
                            className="scroll-mt-4"
                            icon="branch-fill"
                            title={trans('How it’s wired')}
                            actions={canManage && externals ? <DashButton size="sm" icon="globe-fill" label={trans('Link external service')} onClick={() => setLinkOpen(true)} /> : undefined}
                        >
                            <ReadmeWiring facts={facts} label={label} />
                            <p className={cn('border-t-[0.5px] border-edge-tray-panel px-4 pt-3 pb-3.5 text-[12px]/[18px]', words ? 'text-fg-muted' : 'animate-pulse text-fg-faint')}>
                                {words ? <ReadmeText text={words.wiring} /> : trans('Writing…')}
                            </p>
                        </DashTray>

                        <DashTray id="readme-services" className="scroll-mt-4" icon="layers-fill" title={trans('What runs here')} meta={String(services.length)}>
                            {!services.length ? (
                                <p className="px-4 py-3.5 text-[13px]/5 text-fg-muted">
                                    {trans('ServerOS didn’t find any services on :name.', {
                                        name: machineName,
                                    })}
                                </p>
                            ) : null}
                            {services.map((service, index) => (
                                <div key={service.id} className={cn('flex items-center gap-3 py-[11px] pr-4 pl-3.5', index ? 'border-t-[0.5px] border-edge-tray-panel' : '')}>
                                    <span className="flex size-[30px] shrink-0 items-center justify-center rounded-[8px] border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] dark:border-[#424242] dark:bg-[#262626]">
                                        {service.kind === 'site' ? <FilledIcon name="docs-fill" className="text-fg-muted" /> : <BrandLogo name={service.logo} src={service.iconUrl} />}
                                    </span>
                                    <div className="flex min-w-0 grow flex-col gap-0.5">
                                        <span className="truncate text-[13px]/[18px] font-medium text-fg-primary">{service.name}</span>
                                        <span className={cn('text-[12px]/[17px]', words ? 'text-fg-muted' : 'animate-pulse text-fg-faint')}>
                                            {words ? <ReadmeText text={words.services[service.id] ?? ''} /> : trans('Writing…')}
                                        </span>
                                    </div>
                                    <div className="flex w-[150px] shrink-0 items-center justify-end gap-2 text-right whitespace-nowrap max-sm:w-auto">
                                        <span className="text-[12px]/4 text-fg-secondary">{how(service)}</span>
                                        {service.ports.length ? (
                                            <span className="truncate font-ui-mono text-[11px]/4 text-fg-muted">{service.ports.map((port) => `:${port}`).join(' ')}</span>
                                        ) : null}
                                    </div>
                                </div>
                            ))}
                        </DashTray>

                        <DashTray id="readme-data" className="scroll-mt-4" icon="database-fill" title={trans('Where data lives')}>
                            {!facts.data.length ? (
                                <p className="px-4 py-3.5 text-[13px]/5 text-fg-muted">
                                    {trans('ServerOS didn’t find any data on :name.', {
                                        name: machineName,
                                    })}
                                </p>
                            ) : (
                                <div className="overflow-x-auto">
                                    <div className="min-w-[640px]">
                                        <div className="flex items-center px-4 py-[9px] text-[12px]/4 text-fg-muted">
                                            <span className="w-[150px] shrink-0">{trans('What')}</span>
                                            <span className="min-w-0 grow">{trans('Where')}</span>
                                            <span className="w-20 shrink-0">{trans('Size')}</span>
                                            <span className="w-[290px] shrink-0">{trans('Backup')}</span>
                                        </div>
                                        {facts.data.map((row) => (
                                            <div key={row.id} className="flex items-center border-t-[0.5px] border-edge-tray-panel px-4 py-[11px]">
                                                <span className="w-[150px] shrink-0 truncate pr-3 text-[13px]/[18px] font-medium text-fg-primary">{row.what}</span>
                                                <span className="min-w-0 grow truncate pr-3 font-ui-mono text-[12px]/[18px] text-fg-secondary" title={row.where}>
                                                    {row.where}
                                                </span>
                                                <span className="w-20 shrink-0 text-[13px]/[18px] text-fg-secondary">{row.size === null ? '–' : bytesLabel(row.size)}</span>
                                                <span className="flex w-[290px] shrink-0 items-center gap-[7px]">
                                                    <span className={cn('size-1.5 shrink-0 rounded-full', dataDot[row.tone])} />
                                                    <span className="truncate text-[12px]/4 text-fg-secondary">{row.backup}</span>
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </DashTray>

                        <DashTray
                            id="readme-risks"
                            className="scroll-mt-4"
                            icon="info-fill"
                            title={trans('What’s risky')}
                            meta={<span className={risks.some((risk) => risk.severity === 'urgent') ? 'text-status-down' : ''}>{riskMeta || trans('Nothing')}</span>}
                        >
                            {!risks.length ? <p className="px-4 py-3.5 text-[13px]/5 text-fg-muted">{trans('Nothing ServerOS can see needs fixing on :name.', { name: machineName })}</p> : null}
                            {risks.map((risk, index) => (
                                <div key={risk.id} className={cn('flex items-center gap-3 py-3 pr-3.5 pl-4', index ? 'border-t-[0.5px] border-edge-tray-panel' : '')}>
                                    <span className={cn('size-[7px] shrink-0 rounded-full', riskDot[risk.severity])} aria-label={risk.severity === 'urgent' ? trans('Urgent') : trans('To fix')} />
                                    <div className="flex min-w-0 grow flex-col gap-0.5">
                                        <span className="text-[13px]/[18px] font-medium text-fg-primary">{risk.title}</span>
                                        <span className="text-[12px]/[17px] text-fg-muted">{risk.detail}</span>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        {risk.ask ? <DashButton icon="sparkle-fill" aria-label={trans('Ask AI')} title={trans('Ask AI')} onClick={() => askRisk(risk)} /> : null}
                                        {risk.action && risk.kind === 'updates' && canManage ? (
                                            <DashButton label={risk.action} onClick={() => onRisk(risk)} />
                                        ) : risk.action && risk.href ? (
                                            <DashButton label={risk.kind === 'updates' ? trans('See updates') : risk.action} href={risk.href} />
                                        ) : null}
                                    </div>
                                </div>
                            ))}
                        </DashTray>

                        <DashTray id="readme-good" className="scroll-mt-4" icon="setup-fill" title={trans('Looks good')} meta={String(facts.good.length)} panelClass="py-1.5">
                            {!facts.good.length ? <p className="px-4 py-2 text-[13px]/5 text-fg-muted">{trans('Nothing to show here yet.')}</p> : null}
                            {facts.good.map((item) => (
                                <div key={item.id} className="flex items-center gap-2.5 px-4 py-[7px]">
                                    <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-status-live/14 text-status-live">
                                        <FilledIcon name="check" size={11} />
                                    </span>
                                    <span className="text-[13px]/[18px] text-fg-secondary">{item.text}</span>
                                </div>
                            ))}
                        </DashTray>
                    </>
                ) : (
                    <p className="animate-pulse text-[16px]/[27px] text-fg-faint">{trans('Writing…')}</p>
                )}
            </div>

            <div className="w-[316px] shrink-0 border-l-[0.5px] border-edge-tabs max-xl:w-full max-xl:border-t-[0.5px] max-xl:border-l-0">
                <aside className="flex flex-col gap-[22px] p-5 xl:sticky xl:top-0" aria-label={trans('About this readme')}>
                    <section className="flex flex-col items-start gap-2.5">
                        <h2 className="text-[13px]/[18px] font-medium text-fg-primary">{trans('About this readme')}</h2>
                        <p className="text-[12px]/[18px] text-fg-muted">{about}</p>
                        <DashButton
                            icon={ArrowUpCircleFill}
                            label={writing ? trans('Writing…') : trans('Write it again')}
                            loading={requested || writing}
                            disabled={!readme?.scanned || readme.writesLeft === 0}
                            title={readme?.writesLeft === 0 ? trans('It was written again a few times this hour. Try again later.') : undefined}
                            onClick={writeAgain}
                        />
                    </section>

                    <section className="flex flex-col items-start gap-2.5">
                        <h2 className="text-[13px]/[18px] font-medium text-fg-primary">{trans('Keep a copy')}</h2>
                        <button
                            type="button"
                            className="flex cursor-pointer items-center gap-2 text-[13px]/[18px] text-fg-secondary hover:text-fg-primary disabled:cursor-default disabled:opacity-50"
                            disabled={!readme?.markdown}
                            onClick={() => void copy()}
                        >
                            <FilledIcon name="copy" size={14} className="text-fg-muted" />
                            {trans('Copy as Markdown')}
                        </button>
                        {readme?.repository?.connected && readme.canCommit ? (
                            <button
                                type="button"
                                className="flex cursor-pointer items-center gap-2 text-left text-[13px]/[18px] text-fg-secondary hover:text-fg-primary disabled:cursor-default disabled:opacity-50"
                                disabled={committing || !readme.markdown}
                                onClick={commit}
                            >
                                <BrandLogo name="github" size={14} />
                                {committing
                                    ? trans('Adding to :repo…', {
                                          repo: readme.repository.repo,
                                      })
                                    : trans('Add to :repo as :file', {
                                          repo: readme.repository.repo,
                                          file: readme.repository.file,
                                      })}
                            </button>
                        ) : (
                            <Link href={codeUrl} className="flex items-center gap-2 text-left text-[13px]/[18px] text-fg-secondary hover:text-fg-primary" title={linkTitle}>
                                <BrandLogo name="github" size={14} />
                                {readme?.repository
                                    ? readme.repository.connected
                                        ? trans('Add to :repo as :file', {
                                              repo: readme.repository.repo,
                                              file: readme.repository.file,
                                          })
                                        : trans('Connect GitHub in Code to add it to :repo', {
                                              repo: readme.repository.repo,
                                          })
                                    : trans('Set up a code repository to keep it in git')}
                            </Link>
                        )}
                        {readme?.repository?.pullRequest ? (
                            <a href={readme.repository.pullRequest} target="_blank" rel="noopener" className="pl-[22px] text-[12px]/4 text-fg-muted hover:text-fg-secondary">
                                {trans('Open the pull request')}
                            </a>
                        ) : null}
                    </section>

                    <section className="flex flex-col gap-2.5">
                        <h2 className="text-[13px]/[18px] font-medium text-fg-primary">{trans('Ask about :name', { name: machineName })}</h2>
                        <form
                            className="flex h-9 items-center gap-2 rounded-[9px] border-[0.5px] border-[#d4d4d4] bg-surface-field px-2.5 focus-within:border-edge-strong dark:border-[#333] dark:bg-[#131313]"
                            onSubmit={(e) => {
                                e.preventDefault();
                                ask();
                            }}
                        >
                            <FilledIcon name="sparkle-fill" size={13} className="text-fg-muted" />
                            <input
                                value={question}
                                onChange={(e) => setQuestion(e.target.value)}
                                type="text"
                                className="min-w-0 grow bg-transparent text-[13px]/[18px] text-fg-primary outline-none placeholder:text-fg-faint"
                                placeholder={placeholder}
                                aria-label={trans('Ask about :name', { name: machineName })}
                                maxLength={500}
                            />
                        </form>
                    </section>

                    <nav className="flex flex-col items-start gap-2.5" aria-label={trans('On this page')}>
                        <h2 className="text-[13px]/[18px] font-medium text-fg-primary">{trans('On this page')}</h2>
                        {SECTIONS.map((section) => (
                            <a
                                key={section.id}
                                href={`#${section.id}`}
                                className={cn('text-[13px]/[18px] transition-colors hover:text-fg-primary', active === section.id ? 'text-fg-primary' : 'text-fg-secondary')}
                                onClick={(e) => {
                                    e.preventDefault();
                                    jump(section.id);
                                }}
                            >
                                {section.label()}
                            </a>
                        ))}
                    </nav>
                </aside>
            </div>

            {externals ? (
                <LinkExternalDialog open={linkOpen} onOpenChange={setLinkOpen} workspaceSlug={workspaceSlug} machineId={machineId} machineName={machineName} externals={externals} />
            ) : null}
        </div>
    );
}
