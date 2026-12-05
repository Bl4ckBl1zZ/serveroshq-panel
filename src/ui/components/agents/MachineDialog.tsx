/** resources/js/components/agents/MachineDialog.vue */
import { Check, Loader2, Search } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import ServersIcon from '@/ui/components/icons/ServersIcon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import type { ServiceTemplate } from '@/ui/components/workspace/DeployServiceDialog';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';
import { buyAgentTime } from './agentTasks';
import type { Hosting } from './agentTasks';

const DeployServiceDialog = lazy(() => import('@/ui/components/workspace/DeployServiceDialog'));

export type Box = {
    id: number;
    name: string;
    online: boolean;
    slots: number;
    running: number;
    containers: { key: string; name: string; agent: boolean }[];
};

const blueButton =
    'inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] bg-[linear-gradient(180deg,rgb(255_255_255/.09)_0%,rgb(255_255_255/.05)_49%,transparent_51%),linear-gradient(180deg,#3D5EF0_0%,#1621D1_100%)] px-4 text-[14px]/4 font-medium text-white shadow-[inset_0_0.5px_0_rgb(255_255_255/.32),inset_0_0_0_0.5px_rgb(255_255_255/.1),0_1px_2px_rgb(2_3_14/.3)] transition-[filter,scale] duration-150 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) active:scale-[0.97] disabled:opacity-60 motion-reduce:active:scale-100';

const agentsOn = (box: Box) => box.containers.filter((c) => c.agent);

const WAIT_FOR_AGENT_MS = 10 * 60_000;

export default function MachineDialog({
    boxes,
    machineId,
    service,
    canDeploy,
    machineOnly,
    hosting,
    hosted,
    ownLocked,
    open,
    onOpenChange,
    onPick,
    onPickHosted,
}: {
    boxes: Box[];
    machineId: number;
    service: string;
    canDeploy: boolean;
    /** For the server agent: pick a machine, not a container. */
    machineOnly?: boolean;
    /** ServerOS's own machines, offered above the workspace's. */
    hosting?: Hosting | null;
    hosted?: boolean;
    /** The workspace's own machines need Pro for agents; ServerOS's don't. */
    ownLocked?: boolean;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onPick?: (machineId: number, service: string) => void;
    onPickHosted?: () => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();
    const billingHref = workspacePath('/billing');
    const greyButton = appButtonClasses('secondary', 'md', 'h-9 px-3.5 text-[14px]/4');

    // With ServerOS offered, the picker is wide: its card on the left, the
    // workspace's own machines on the right.
    const wide = !!hosting && !machineOnly;

    const [buying, setBuying] = useState(false);
    const [packs, setPacks] = useState(1);
    const [choosingPack, setChoosingPack] = useState(false);
    const chosenPack = hosting?.packs.find((p) => p.packs === packs) ?? hosting?.packs[0] ?? null;
    // Out of time, the packs show straight away; with time, behind Add time.
    const showPacks = !!hosting && (!hosting.hasTime || choosingPack);

    async function buy(): Promise<void> {
        if (!hosting?.buyUrl || buying) return;
        setBuying(true);
        try {
            await buyAgentTime(hosting.buyUrl, packs);
        } catch (e) {
            toast.error(e instanceof Error ? e.message : String(e));
            setBuying(false);
        }
    }

    // What a task on ServerOS's machines gets, like a plan's list on /pricing.
    const features = hosting
        ? [
              trans(':count agents at once', {
                  count: String(hosting.concurrent),
              }),
              trans('Its own machine, deleted when it’s done'),
              trans('A browser to check its work, with screenshots'),
              trans('By the minute, :min minutes minimum per agent', {
                  min: String(hosting.minimum),
              }),
          ]
        : [];

    function chooseHosted(): void {
        setWaiting(null);
        onPickHosted?.();
        onOpenChange(false);
    }

    const [search, setSearch] = useState('');

    useWatch(open, (isOpen) => {
        if (!isOpen) return;
        setChoosingPack(false);
        setSearch('');
    });

    const seen: Record<string, number> = {};
    for (const box of boxes) seen[box.name] = (seen[box.name] ?? 0) + 1;
    const duplicate = (box: Box) => (seen[box.name] ?? 0) > 1;

    const q = search.trim().toLowerCase();
    const matches = (text: string) => !q || text.toLowerCase().includes(q);

    // A machine shows when its name matches, or one of its containers does.
    const rank = (box: Box) => (agentsOn(box).length ? 0 : 2) + (box.online ? 0 : 1);
    const shown = boxes
        .map((box) => ({
            box,
            agents: agentsOn(box).filter((c) => matches(box.name) || matches(c.name)),
            others: box.containers.filter((c) => !c.agent && (matches(box.name) || matches(c.name))),
        }))
        .filter(({ box, agents, others }) => matches(box.name) || agents.length || others.length)
        .sort((a, b) => rank(a.box) - rank(b.box) || a.box.name.localeCompare(b.box.name));

    function pick(box: Box, key: string): void {
        // A manual pick wins over a Coding agent still being set up.
        setWaiting(null);
        onPick?.(box.id, key);
        onOpenChange(false);
    }

    // Setting up a Coding agent: the deploy dialog opens on its template, and
    // once it's queued the new container is picked as soon as the machine
    // reports it.
    const [deploying, setDeploying] = useState<{ machine: Box; templates: ServiceTemplate[] } | null>(null);
    const [deployOpen, setDeployOpen] = useState(false);
    const [loadingTemplates, setLoadingTemplates] = useState<number | null>(null);
    const [waiting, setWaiting] = useState<{ machineId: number; known: string[] } | null>(null);

    async function deployOn(box: Box): Promise<void> {
        setLoadingTemplates(box.id);
        try {
            const response = await fetch(
                onWorkspace(
                    agentsRoutes.templates({
                        workspace: page.props.workspace.slug,
                        machine: box.id,
                    }),
                ).url,
                {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                },
            );
            if (!response.ok) throw new Error();
            setDeploying({
                machine: box,
                templates: ((await response.json()) as { templates?: ServiceTemplate[] }).templates ?? [],
            });
            onOpenChange(false);
            setDeployOpen(true);
        } catch {
            toast.error(trans('Couldn’t load the templates. Try again.'));
        } finally {
            setLoadingTemplates(null);
        }
    }

    function onDeployed(): void {
        const box = deploying?.machine;
        if (!box) return;
        setWaiting({
            machineId: box.id,
            known: box.containers.map((c) => c.key),
        });
    }

    // Back to choosing once the deploy dialog closes.
    function onDeployOpenChange(isOpen: boolean): void {
        setDeployOpen(isOpen);
        if (!isOpen && deploying) {
            setDeploying(null);
            onOpenChange(true);
        }
    }

    const waitingFor = waiting?.machineId ?? null;
    useEffect(() => {
        if (waitingFor === null) return;
        const poll = setInterval(() => {
            if (document.visibilityState === 'visible') {
                router.reload({ only: ['boxes'] });
            }
        }, 4000);
        // A deploy that failed or never reports its container: stop waiting.
        const giveUp = setTimeout(() => setWaiting(null), WAIT_FOR_AGENT_MS);
        return () => {
            clearInterval(poll);
            clearTimeout(giveUp);
        };
    }, [waitingFor]);

    useWatch(boxes, (next) => {
        const wait = waiting;
        if (!wait) return;
        const box = next.find((b) => b.id === wait.machineId);
        const fresh = box?.containers.find((c) => c.agent && !wait.known.includes(c.key));
        if (box && fresh) {
            setWaiting(null);
            onPick?.(box.id, fresh.key);
            toast.success(
                trans('The Coding agent is running on :machine.', {
                    machine: box.name,
                }),
            );
        }
    });

    return (
        <>
            <Dialog open={open} onOpenChange={onOpenChange}>
                <DialogContent className={cn('workspace-panel ds-modal flex max-h-[min(86vh,680px)] flex-col gap-0 overflow-hidden p-0 font-ui text-foreground', wide ? 'sm:max-w-lg md:max-w-[880px]' : 'sm:max-w-lg')}>
                    <div className="flex shrink-0 flex-col gap-1 px-5 pt-5 pb-4">
                        <DialogTitle className="text-base/6 font-semibold">{machineOnly ? trans('Choose a machine') : trans('Where should your agents run?')}</DialogTitle>
                        <DialogDescription className={cn('text-[13px]/5 text-(--ds-text-muted)', wide && 'sr-only')}>
                            {machineOnly
                                ? trans('The server agent reads the machine’s logs and services, and asks before it changes anything.')
                                : trans('Agents work in a Coding agent container on one of your machines.')}
                        </DialogDescription>
                    </div>

                    <div className={cn('min-h-0 flex-1 overflow-y-auto', wide && 'md:flex md:overflow-hidden')}>
                        {/* ServerOS's own machines: first, because they need nothing set up. Styled like the featured plan on /pricing. */}
                        {hosting && !machineOnly ? (
                            <section
                                className="mx-5 mb-5 rounded-[17px] bg-[linear-gradient(180deg,#0A1250_0%,#1621D1_60%,#3D5EF0_100%)] p-[5px] shadow-[0_24px_60px_-24px_rgb(2_3_14/.7)] md:mr-0 md:w-[380px] md:shrink-0 md:self-start"
                                aria-label={trans('ServerOS’s machines')}
                            >
                                <div className="flex flex-col overflow-hidden rounded-[12px]">
                                    <div className="bg-(--ds-card) p-5">
                                        <h4 className="flex h-7 items-center gap-2 text-[15px]/5 font-semibold text-(--ds-text-strong)">
                                            ServerOS
                                            <span className="inline-flex h-[22px] items-center rounded-full bg-[#2B45E3]/10 px-2 text-[12px]/4 font-normal text-[#1F3BD6] dark:bg-[#6C88FF]/15 dark:text-[#A9B8FF]">{trans('New')}</span>
                                        </h4>
                                        <p className="mt-2 text-[18px]/6 tracking-[-0.02em] text-balance">
                                            <span className="text-(--ds-text-faint)">{trans('Agents, without a server.')}</span> <span className="text-(--ds-text-strong)">{trans('Nothing to set up or pay monthly.')}</span>
                                        </p>
                                        <p className="mt-5 whitespace-nowrap">
                                            <span className="text-[40px]/[44px] tracking-[-0.03em] text-(--ds-text-strong) tabular-nums">{chosenPack?.price}</span>
                                            <span className="ml-1.5 text-[13px]/5 text-(--ds-text-muted)">
                                                {trans('for :hours agent-hours', {
                                                    hours: String(chosenPack?.hours ?? ''),
                                                })}
                                            </span>
                                        </p>
                                        <p className="mt-1 text-[12.5px]/5 text-(--ds-text-muted)">
                                            {hosting.hasTime
                                                ? trans(':balance of agent time left', {
                                                      balance: hosting.balance ?? '',
                                                  })
                                                : trans('Paid upfront, no subscription')}
                                        </p>

                                        {showPacks ? (
                                            <div className="ds-segments ds-segments--sm mt-4" role="group" aria-label={trans('How much agent time')}>
                                                {hosting.packs.map((p) => (
                                                    <button key={p.packs} type="button" className="cursor-pointer" aria-pressed={packs === p.packs} onClick={() => setPacks(p.packs)}>
                                                        {trans(':hours hours', {
                                                            hours: String(p.hours),
                                                        })}
                                                    </button>
                                                ))}
                                            </div>
                                        ) : null}

                                        <div className="mt-5 flex items-center gap-2">
                                            {showPacks ? (
                                                <>
                                                    {hosting.buyUrl ? (
                                                        <button type="button" className={cn(blueButton, 'flex-1')} disabled={buying} onClick={() => void buy()}>
                                                            {buying ? <Loader2 className="size-3.5 animate-spin" /> : null}
                                                            {trans('Buy for :price', {
                                                                price: chosenPack?.price ?? '',
                                                            })}
                                                        </button>
                                                    ) : (
                                                        <p className="flex-1 text-[13px]/5 text-(--ds-text-muted)">{trans('Someone who manages billing can buy agent time for this workspace.')}</p>
                                                    )}
                                                    {hosting.hasTime ? (
                                                        <button type="button" className={greyButton} onClick={() => setChoosingPack(false)}>
                                                            {trans('Not now')}
                                                        </button>
                                                    ) : null}
                                                </>
                                            ) : (
                                                <>
                                                    <button type="button" className={cn(blueButton, 'flex-1')} onClick={chooseHosted}>
                                                        {hosted ? <Check className="size-3.5" strokeWidth={2.5} /> : null}
                                                        {hosted ? trans('Running on ServerOS') : trans('Use ServerOS')}
                                                    </button>
                                                    {hosting.buyUrl ? (
                                                        <button type="button" className={greyButton} onClick={() => setChoosingPack(true)}>
                                                            {trans('Add time')}
                                                        </button>
                                                    ) : null}
                                                </>
                                            )}
                                        </div>
                                    </div>

                                    <div className="bg-[radial-gradient(120%_80%_at_85%_0%,rgb(61_94_240/.55),transparent_60%),linear-gradient(180deg,#0A1250_0%,#1621D1_100%)] p-5 text-white">
                                        <p className="text-[13px]/5 text-white/75">{trans('Every task gets')}</p>
                                        <ul className="mt-3 grid gap-2.5">
                                            {features.map((feature) => (
                                                <li key={feature} className="flex items-start gap-2.5 text-[13.5px]/5">
                                                    <Check className="mt-0.5 size-4 shrink-0 text-white/80" strokeWidth={2.5} aria-hidden="true" />
                                                    {feature}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                </div>
                            </section>
                        ) : null}

                        <div className={cn(wide && 'md:min-h-0 md:flex-1 md:overflow-y-auto md:pl-3')}>
                            {hosting && !machineOnly && boxes.length ? <h3 className="px-5 pb-2 text-[12px]/4 font-medium text-(--ds-text-muted)">{trans('Or one of your machines')}</h3> : null}
                            {ownLocked && !machineOnly && boxes.length ? (
                                <p className="px-5 pb-2 text-[12.5px]/5 text-(--ds-text-muted)">
                                    {trans('Agents on your own machines come with Pro.')}{' '}
                                    <a href={billingHref} className="font-medium text-(--ds-blue) hover:underline hover:underline-offset-4">
                                        {trans('Choose a plan')}
                                    </a>
                                </p>
                            ) : null}

                            {boxes.length > 4 ? (
                                <label className="mx-5 mb-3 flex h-9 shrink-0 items-center gap-2 rounded-[9px] border border-(--ds-border-strong) bg-(--ds-field) px-3 focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-(--ds-ring)">
                                    <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                                    <span className="sr-only">{trans('Search machines and containers')}</span>
                                    <input
                                        value={search}
                                        onChange={(e) => setSearch(e.target.value)}
                                        className="min-w-0 grow bg-transparent text-[13px]/4 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint)"
                                        placeholder={trans('Search machines and containers')}
                                        autoComplete="off"
                                        spellCheck={false}
                                    />
                                </label>
                            ) : null}

                            <ul
                                className={cn('flex flex-col gap-px px-2.5 pt-1 pb-3', machineOnly && 'border-t border-(--ds-divider) pt-2', ownLocked && !machineOnly && 'pointer-events-none opacity-45 select-none')}
                                inert={ownLocked && !machineOnly}
                            >
                                {shown.map(({ box, agents, others: rest }) => {
                                    const direct = machineOnly || agents.length === 1;
                                    const rowClass = cn(
                                        'flex h-12 w-full items-center gap-3 rounded-[10px] px-3 text-left',
                                        direct ? 'cursor-pointer transition-colors hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)' : '',
                                        !box.online && 'opacity-60',
                                    );
                                    const body = (
                                        <>
                                            <ServersIcon className={cn('size-4 shrink-0', box.online ? 'text-(--ds-text-secondary)' : 'text-(--ds-text-faint)')} />
                                            <span className="flex min-w-0 flex-1 flex-col">
                                                <span className="truncate text-[13.5px]/5 font-medium">
                                                    {box.name} {duplicate(box) ? <span className="font-normal text-(--ds-text-faint)">#{box.id}</span> : null}
                                                </span>
                                                <span className="flex items-center gap-1.5 truncate text-[12px]/4 text-(--ds-text-muted)">
                                                    <span className={cn('size-1.5 shrink-0 rounded-full', box.online ? 'bg-(--ds-green)' : 'bg-(--ds-text-faint)')} />
                                                    {!box.online
                                                        ? trans('Offline')
                                                        : machineOnly
                                                          ? trans('Online')
                                                          : waiting?.machineId === box.id
                                                            ? trans('Setting up a Coding agent')
                                                            : !agents.length
                                                              ? trans('No Coding agent yet')
                                                              : box.running
                                                                ? trans(':running of :slots agents working', {
                                                                      running: String(box.running),
                                                                      slots: String(box.slots),
                                                                  })
                                                                : trans('Ready, :slots agents at once', {
                                                                      slots: String(box.slots),
                                                                  })}
                                                </span>
                                            </span>
                                            {machineId === box.id && (machineOnly || (agents.length === 1 && service === agents[0].key)) ? (
                                                <Check className="size-4 shrink-0 text-(--ds-blue)" strokeWidth={2.25} />
                                            ) : waiting?.machineId === box.id ? (
                                                <Loader2 className="size-4 shrink-0 animate-spin text-(--ds-text-muted) motion-reduce:animate-none" />
                                            ) : !machineOnly && canDeploy && box.online && !agents.length ? (
                                                <button type="button" className={appButtonClasses('secondary', 'sm')} disabled={loadingTemplates !== null} onClick={() => void deployOn(box)}>
                                                    {loadingTemplates === box.id ? <Loader2 className="size-3 animate-spin" /> : null}
                                                    {trans('Set up')}
                                                </button>
                                            ) : null}
                                        </>
                                    );

                                    return (
                                        <li key={box.id}>
                                            {/* The machine: picked straight away when it has one Coding agent. */}
                                            {direct ? (
                                                <button type="button" className={rowClass} onClick={() => (machineOnly ? pick(box, '') : pick(box, agents[0].key))}>
                                                    {body}
                                                </button>
                                            ) : (
                                                <div className={rowClass}>{body}</div>
                                            )}

                                            {/* More than one Coding agent, or a search that matched other containers: pick which. */}
                                            {!machineOnly
                                                ? [...(agents.length > 1 ? agents : []), ...(search ? rest : [])].map((c) => (
                                                      <button
                                                          key={c.key}
                                                          type="button"
                                                          className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-[9px] pr-3 pl-10 text-left transition-colors hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                                                          title={c.agent ? undefined : trans('It needs git and Claude Code or Codex installed.')}
                                                          onClick={() => pick(box, c.key)}
                                                      >
                                                          <span className="truncate font-ui-mono text-[12.5px] text-(--ds-text-secondary)">{c.name}</span>
                                                          {machineId === box.id && service === c.key ? <Check className="ml-auto size-4 shrink-0 text-(--ds-blue)" strokeWidth={2.25} /> : null}
                                                      </button>
                                                  ))
                                                : null}
                                        </li>
                                    );
                                })}

                                {!shown.length ? <li className="px-3 py-8 text-center text-[13px]/5 text-(--ds-text-muted)">{boxes.length ? trans('No machine or container matches.') : trans('Connect a machine first.')}</li> : null}
                            </ul>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            {deploying ? (
                <Suspense fallback={null}>
                    <DeployServiceDialog
                        open={deployOpen}
                        onOpenChange={onDeployOpenChange}
                        templates={deploying.templates}
                        machineId={deploying.machine.id}
                        startWith="coding-agent"
                        backCloses
                        onDeployed={onDeployed}
                    />
                </Suspense>
            ) : null}
        </>
    );
}
