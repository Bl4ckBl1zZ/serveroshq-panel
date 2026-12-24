/** resources/js/components/home/HomeStartCard.vue */
import { useEffect, useState } from 'react';
import type { ComponentType } from 'react';
import close from '@/ui/components/dash/assets/close-small.svg';
import DashButton from '@/ui/components/dash/DashButton';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { packageModules } from '@/ui/extensions';
import { docsUrl } from '@/ui/lib/docs';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';

const tiles = [
    { key: 'terminal', icon: 'terminal-fill', left: 30, top: 40, box: 38, size: 34, radius: 9.5, iconSize: 17, turn: 8, delay: 0.7 },
    { key: 'docs', icon: 'docs-fill', left: 200, top: 32, box: 36, size: 32, radius: 9, iconSize: 16, turn: -7, delay: 1.1 },
] as const;

const stars = [
    { left: 84.66, top: 13.64, size: 2, bright: true },
    { left: 172.41, top: 58.38, size: 1.5, bright: false },
    { left: 238.97, top: 12.62, size: 2, bright: true },
    { left: 18.42, top: 18.41, size: 1.5, bright: false },
    { left: 96.39, top: 79.95, size: 1, bright: false },
    { left: 254.89, top: 80.74, size: 1.5, bright: false },
    { left: 65.75, top: 93.85, size: 1, bright: false },
] as const;

const gridLines = [10.81, 98.17, 186.44, 265.7] as const;

function notDismissed(key: string): boolean {
    try {
        return window.localStorage.getItem(key) === null;
    } catch {
        return true;
    }
}

// What a package adds under the card's buttons.
const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/workspace/Home/start');

export default function HomeStartCard({ onConnect }: { onConnect?: () => void }) {
    const page = usePage<{ workspace?: { id: number }; docsUrl?: string | null }>();
    const docs = page.props.docsUrl ? docsUrl(page.props.docsUrl) : null;
    const storageKey = `serveros:start-card:${page.props.workspace?.id ?? 'none'}`;

    const [shown, setShown] = useState(false);

    useEffect(() => {
        // onMounted: storage is only in the browser.
        const timer = setTimeout(() => setShown(notDismissed(storageKey)));

        return () => clearTimeout(timer);
    }, [storageKey]);

    function dismiss(): void {
        setShown(false);
        try {
            window.localStorage.setItem(storageKey, '1');
        } catch {
            setShown(false);
        }
    }

    return (
        <Transition name="start-card" appear>
            {shown ? (
                <aside className="start-card dark fixed right-6 bottom-6 z-30 w-[300px] max-sm:hidden" aria-label={trans('Get started')}>
                    <div className="relative flex flex-col overflow-clip rounded-[12px] border-[0.5px] border-[#262626] bg-[#181818] px-3.5 pt-3 pb-3.5 font-ui shadow-[0_8px_16px_-8px_rgb(0_0_0/0.35),0_1px_2px_rgb(0_0_0/0.5)]">
                        <div className="relative h-[112px] w-[272px] shrink-0 overflow-clip" aria-hidden="true">
                            {gridLines.map((x) => (
                                <span key={x} className="absolute top-2 h-[98px] w-px bg-linear-to-b from-white/0 via-white/7 via-70% to-white/0" style={{ left: `${x}px` }} />
                            ))}
                            {stars.map((star, index) => (
                                <span
                                    key={index}
                                    className={cn('absolute rounded-full bg-white', star.bright ? 'opacity-75' : 'opacity-45')}
                                    style={{ left: `${star.left}px`, top: `${star.top}px`, width: `${star.size}px`, height: `${star.size}px` }}
                                />
                            ))}
                            <span className="absolute top-[90px] left-[60px] h-12 w-[152px] rounded-[50%] bg-[rgb(61_94_240/0.42)] blur-[10px]" />
                            <span className="absolute top-[111px] left-[30px] h-px w-[212px] bg-[linear-gradient(90deg,rgb(61_94_240/0)_0%,rgb(124_147_255/0.8)_30%,#fff_50%,rgb(124_147_255/0.8)_70%,rgb(61_94_240/0)_100%)] opacity-80" />
                            <span className="absolute top-[66px] left-[135.5px] h-[45px] w-px bg-[repeating-linear-gradient(180deg,rgb(124_147_255/0.7)_0_3px,transparent_3px_6px)]" />

                            <span className="start-card-float absolute top-[12px] left-[110px] flex size-[54px] items-center justify-center">
                                <span className="relative flex size-[48px] -rotate-4 items-center justify-center overflow-clip rounded-[13px] border-[0.37px] border-white/60 bg-linear-to-b from-white to-[#e0e0e0] shadow-[0_4px_8px_-1px_rgb(0_0_0/0.45)]">
                                    <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
                                        <rect x="3.5" y="4.5" width="21" height="8" rx="2.4" fill="#1c1c1c" />
                                        <rect x="3.5" y="15.5" width="21" height="8" rx="2.4" fill="#1c1c1c" />
                                        <circle cx="8" cy="8.5" r="1.4" fill="#3d68ff" />
                                        <circle cx="8" cy="19.5" r="1.4" fill="#3ec46d" />
                                        <path d="M12.5 8.5h8M12.5 19.5h8" stroke="#5c5c5c" strokeWidth="1.3" strokeLinecap="round" />
                                    </svg>
                                    <span className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0.74px_0_rgb(255_255_255/0.9)]" />
                                </span>
                            </span>

                            {tiles.map((tile) => (
                                <span
                                    key={tile.key}
                                    className="start-card-float absolute flex items-center justify-center"
                                    style={{ left: `${tile.left}px`, top: `${tile.top}px`, width: `${tile.box}px`, height: `${tile.box}px`, animationDelay: `${tile.delay}s` }}
                                >
                                    <span
                                        className="relative flex shrink-0 items-center justify-center overflow-clip border-[0.37px] border-white/14 bg-linear-to-b from-[#3d3d3d] to-[#212121] text-white/80 shadow-[0_4px_8px_-1px_rgb(0_0_0/0.45)]"
                                        style={{ width: `${tile.size}px`, height: `${tile.size}px`, borderRadius: `${tile.radius}px`, transform: `rotate(${tile.turn}deg)` }}
                                    >
                                        <FilledIcon name={tile.icon} size={tile.iconSize} />
                                        <span className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0.74px_0_rgb(255_255_255/0.12)]" />
                                    </span>
                                </span>
                            ))}
                        </div>

                        <div className="flex flex-col gap-[3px] py-3">
                            <p className="text-[14px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Connect your first server')}</p>
                            <p className="text-[12px]/[17px] text-fg-muted">
                                {trans('Run one command on a Linux server you already have. ServerOS finds what’s running on it and keeps an eye on it from here.')}
                            </p>
                        </div>

                        <div className="flex gap-2">
                            <DashButton className="flex-1" icon="plug" label={trans('Connect a server')} onClick={() => onConnect?.()} />
                            {docs ? <DashButton href={docs} external icon="docs-fill" label={trans('Docs')} /> : null}
                        </div>

                        <ExtensionSlot name="workspace/Home/start" parts={slotParts} />

                        <button
                            type="button"
                            className="absolute top-3 right-2 flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-white/45 transition-colors hover:bg-white/8 hover:text-white/80 focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                            aria-label={trans('Dismiss')}
                            onClick={dismiss}
                        >
                            <span className="flex size-3" aria-hidden="true" dangerouslySetInnerHTML={{ __html: close }} />
                        </button>
                    </div>
                </aside>
            ) : null}
        </Transition>
    );
}
