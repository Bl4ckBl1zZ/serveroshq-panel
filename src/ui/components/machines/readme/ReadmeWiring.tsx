import { useCallback, useEffect, useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import ExternalLogo from '@/ui/components/externalServices/ExternalLogo';
import { kindLabel } from '@/ui/components/externalServices/externalServices';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { ReadmeChip, ReadmeFacts } from '@/ui/components/machines/readme/readme';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

const chipClass =
    'relative z-10 flex w-max items-center gap-[7px] rounded-[8px] border-[0.5px] border-[#d6d6d6] bg-linear-to-b from-[#fbfbfb] to-[#f1f1f1] py-1.5 pr-[11px] pl-[9px] whitespace-nowrap shadow-[0_1px_2px_rgba(0,0,0,0.12)] dark:border-[#424242] dark:from-[#292929] dark:to-[#202020] dark:shadow-[0_1px_2px_rgba(0,0,0,0.45)]';

function meta(chip: ReadmeChip & { machine?: { name: string } | null }): string | null {
    if (chip.machine) return chip.machine.name;
    if (chip.note === 'static') return 'static';
    return chip.port === null ? null : `:${chip.port}`;
}

type Box = { left: number; right: number; y: number };

function elbow(from: Box, to: Box, mid: number): string {
    if (Math.abs(from.y - to.y) < 1) return `M${from.right} ${from.y}H${to.left}`;

    return `M${from.right} ${from.y}H${mid}V${to.y}H${to.left}`;
}

export default function ReadmeWiring({ facts, label }: { facts: ReadmeFacts; label: string }) {
    const root = useRef<HTMLDivElement | null>(null);
    const [paths, setPaths] = useState<string[]>([]);
    const [tags, setTags] = useState<{ key: string; right: number; top: number }[]>([]);
    const [size, setSize] = useState({ width: 0, height: 0 });

    const entry = facts.wiring.entry;
    const apps = facts.wiring.apps;
    const local = facts.wiring.deps.filter((dep) => dep.machine === null && !dep.external);
    const remote = facts.wiring.deps.filter((dep) => dep.machine !== null || !!dep.external);
    const empty = !entry && apps.length === 0;

    const factsRef = useRef(facts);
    useEffect(() => {
        factsRef.current = facts;
    });

    const draw = useCallback((): void => {
        const el = root.current;
        if (!el) return;
        const wiring = factsRef.current.wiring;
        const base = el.getBoundingClientRect();
        const nextSize = { width: el.scrollWidth, height: el.scrollHeight };
        const next: string[] = [];
        const nextTags: { key: string; right: number; top: number }[] = [];

        const box = (id: string): Box | null => {
            const chip = el.querySelector<HTMLElement>(`[data-chip="${CSS.escape(id)}"]`);
            if (!chip) return null;
            const rect = chip.getBoundingClientRect();

            return {
                left: rect.left - base.left,
                right: rect.right - base.left,
                y: Math.round(rect.top - base.top + rect.height / 2) + 0.5,
            };
        };

        const internet = box('internet');
        const front = wiring.entry ? box(wiring.entry.id) : null;
        if (internet && front) next.push(elbow(internet, front, front.left));

        const appBoxes = wiring.apps
            .map((app) => ({ app, at: box(app.id) }))
            .filter((item): item is { app: (typeof wiring.apps)[number]; at: Box } => item.at !== null);
        if (front) {
            const mid = front.right + 17;
            for (const { app, at } of appBoxes) {
                if (app.routed) next.push(elbow(front, at, mid));
            }
        }

        const appsRight = Math.max(0, ...appBoxes.map((item) => item.at.right));
        const mid = appsRight + 22;
        for (const dep of wiring.deps) {
            const to = box(dep.id);
            if (!to) continue;
            for (const from of appBoxes.filter((item) => dep.from.includes(item.app.id))) {
                next.push(elbow(from.at, to, mid));
            }
            if (dep.machine && dep.private && nextTags.length === 0) {
                nextTags.push({
                    key: dep.id,
                    right: nextSize.width - (to.left - 12),
                    top: to.y - 16.5,
                });
            }
        }

        setSize(nextSize);
        setPaths(next);
        setTags(nextTags);
    }, []);

    useEffect(() => {
        const frame = requestAnimationFrame(draw);
        let observer: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined' && root.current) {
            observer = new ResizeObserver(() => draw());
            observer.observe(root.current);
        }
        void document.fonts?.ready.then(() => draw());

        return () => {
            cancelAnimationFrame(frame);
            observer?.disconnect();
        };
    }, [draw]);

    const wiringKey = JSON.stringify(facts.wiring);
    useEffect(() => {
        const frame = requestAnimationFrame(draw);

        return () => cancelAnimationFrame(frame);
    }, [wiringKey, draw]);

    return (
        <div className="overflow-x-auto">
            <div ref={root} className="relative mx-auto flex w-max min-w-full items-stretch justify-center px-4 py-[18px]">
                <svg className="pointer-events-none absolute inset-0 text-[#c4c4c4] dark:text-[#4a4a4a]" width={size.width} height={size.height} aria-hidden="true">
                    {paths.map((d, index) => (
                        <path key={index} d={d} fill="none" stroke="currentColor" strokeLinejoin="round" />
                    ))}
                </svg>
                {tags.map((tag) => (
                    <span
                        key={tag.key}
                        className="pointer-events-none absolute z-10 text-[10px]/3 whitespace-nowrap text-fg-faint"
                        style={{ right: `${tag.right}px`, top: `${tag.top}px` }}
                    >
                        {trans('private network')}
                    </span>
                ))}

                {!empty ? (
                    <div className="mr-[17px] flex flex-col justify-center pt-[42px] pb-[21px]">
                        <span data-chip="internet" className={chipClass}>
                            <FilledIcon name="globe-fill" size={14} className="text-fg-muted" />
                            <span className="text-[12px]/4 font-medium text-fg-primary">{trans('Internet')}</span>
                        </span>
                    </div>
                ) : null}

                <div
                    className={cn(
                        'relative flex min-h-[200px] items-center rounded-[12px] border border-dashed border-[#cfcfcf] bg-white/[0.01] pt-[42px] pr-[18px] pb-[21px] pl-[26px] dark:border-[#424242]',
                        empty ? 'grow justify-center' : '',
                    )}
                >
                    <span className="absolute top-2.5 left-3.5 text-[11px]/[14px] whitespace-nowrap text-fg-faint">{label}</span>
                    {empty ? <p className="text-[12px]/[18px] text-fg-muted">{trans('Nothing here takes web traffic that ServerOS can see.')}</p> : null}
                    {entry ? (
                        <div className="mr-[33px] flex flex-col justify-center">
                            <span data-chip={entry.id} className={cn(chipClass, entry.state === 'down' ? 'border-status-down/70! dark:border-status-down/70!' : '')}>
                                <BrandLogo name={entry.logo} size={14} />
                                <span className="text-[12px]/4 font-medium text-fg-primary">{entry.name}</span>
                                {entry.port ? <span className="font-ui-mono text-[11px]/[14px] text-fg-muted">:{entry.port}</span> : null}
                                <span
                                    className={cn('size-1.5 rounded-full', entry.state === 'down' ? 'bg-status-down' : 'bg-status-live')}
                                    aria-label={entry.state === 'down' ? trans('Stopped') : trans('Running')}
                                />
                            </span>
                        </div>
                    ) : null}
                    {apps.length ? (
                        <div className={cn('flex flex-col justify-center gap-[25px]', local.length ? 'mr-[42px]' : '')}>
                            {apps.map((app) => (
                                <span key={app.id} data-chip={app.id} className={chipClass}>
                                    {app.note === 'static' ? (
                                        <FilledIcon name="docs-fill" size={14} className="text-fg-muted" />
                                    ) : (
                                        <BrandLogo name={app.logo} size={14} />
                                    )}
                                    <span className="text-[12px]/4 font-medium text-fg-primary">{app.name}</span>
                                    {meta(app) ? (
                                        <span className="font-ui-mono text-[11px]/[14px] text-fg-muted">{app.note === 'static' ? trans('static') : meta(app)}</span>
                                    ) : null}
                                </span>
                            ))}
                        </div>
                    ) : null}
                    {local.length ? (
                        <div className="flex flex-col justify-center gap-[25px]">
                            {local.map((dep) => (
                                <span key={dep.id} data-chip={dep.id} className={chipClass}>
                                    <BrandLogo name={dep.logo} size={14} />
                                    <span className="text-[12px]/4 font-medium text-fg-primary">{dep.name}</span>
                                    {meta(dep) ? <span className="font-ui-mono text-[11px]/[14px] text-fg-muted">{meta(dep)}</span> : null}
                                </span>
                            ))}
                        </div>
                    ) : null}
                </div>

                {remote.length ? (
                    <div className="ml-[28px] flex flex-col justify-center gap-[25px] pt-[42px] pb-[21px]">
                        {remote.map((dep) =>
                            dep.external ? (
                                <a
                                    key={dep.id}
                                    data-chip={dep.id}
                                    href={dep.external.href}
                                    className={cn(chipClass, 'hover:border-[#bdbdbd] focus-visible:outline-2 focus-visible:outline-(--ds-ring) dark:hover:border-[#555]')}
                                >
                                    <ExternalLogo logo={dep.logo} iconUrl={dep.external.iconUrl} kind={dep.external.kind} size={14} />
                                    <span className="text-[12px]/4 font-medium text-fg-primary">{dep.name}</span>
                                    <span className="text-[11px]/[14px] text-fg-muted">{dep.external.provider ?? kindLabel(dep.external.kind)}</span>
                                </a>
                            ) : (
                                <span key={dep.id} data-chip={dep.id} className={chipClass}>
                                    <BrandLogo name={dep.logo} size={14} />
                                    <span className="text-[12px]/4 font-medium text-fg-primary">{dep.name}</span>
                                    <span className="font-ui-mono text-[11px]/[14px] text-fg-muted">{dep.machine?.name}</span>
                                </span>
                            ),
                        )}
                    </div>
                ) : null}
            </div>
        </div>
    );
}
