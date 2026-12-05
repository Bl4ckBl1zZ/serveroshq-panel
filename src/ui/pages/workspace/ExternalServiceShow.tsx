/**
 * An external service: what it is, which services on the workspace's machines use it, and its
 * settings. One imported from Railway also shows what Railway says about it (its state, size,
 * usage, cost and deployments) and can be redeployed, restarted, stopped or resized from here.
 */
import { Check, Ellipsis } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import BrandLogo from "@/ui/components/dash/BrandLogo";
import DashButton from "@/ui/components/dash/DashButton";
import DashHeader from "@/ui/components/dash/DashHeader";
import DashTable from "@/ui/components/dash/DashTable";
import DashTd from "@/ui/components/dash/DashTd";
import DashTh from "@/ui/components/dash/DashTh";
import DashTr from "@/ui/components/dash/DashTr";
import DashTray from "@/ui/components/dash/DashTray";
import ExternalLogo from "@/ui/components/externalServices/ExternalLogo";
import ExternalServiceDialog from "@/ui/components/externalServices/ExternalServiceDialog";
import {
    externalRowStatus,
    externalSubtitle,
    hostAddress,
    webAddress,
} from "@/ui/components/externalServices/externalServices";
import type {
    ExternalLogin,
    ExternalServiceRow,
    LinkableService,
} from "@/ui/components/externalServices/externalServices";
import {
    RAILWAY_DEFAULT_RANGE,
    RAILWAY_HISTORY_EVERY,
    railwayHistoryRefreshes,
    railwayPollEvery,
    railwayPollProps,
} from "@/ui/components/externalServices/railway";
import type {
    RailwayPageProps,
    RailwayRange,
} from "@/ui/components/externalServices/railway";
import RailwayConfirmDialog from "@/ui/components/externalServices/RailwayConfirmDialog";
import RailwayDeleteDialog from "@/ui/components/externalServices/RailwayDeleteDialog";
import RailwayDeploymentsTray from "@/ui/components/externalServices/RailwayDeploymentsTray";
import RailwayDomainButton from "@/ui/components/externalServices/RailwayDomainButton";
import RailwayHeaderActions from "@/ui/components/externalServices/RailwayHeaderActions";
import RailwayResizeDialog from "@/ui/components/externalServices/RailwayResizeDialog";
import RailwaySummary, {
    hasRailwayDomain,
} from "@/ui/components/externalServices/RailwaySummary";
import RailwayUsage from "@/ui/components/externalServices/RailwayUsage";
import { useRailwayActions } from "@/ui/components/externalServices/useRailwayActions";
import FilledIcon from "@/ui/components/icons/FilledIcon";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
} from "@/ui/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/ui/components/ui/dropdown-menu";
import ImageUploadField from "@/ui/components/workspace/ImageUploadField";
import { useWatch } from "@/ui/lib/hooks";
import { trans } from "@/ui/lib/i18n";
import { Head, Link, router, usePage } from "@/ui/lib/inertia";
import { toast } from "@/ui/lib/toast";
import { cn } from "@/ui/lib/utils";
import { onWorkspace, workspacePath } from "@/ui/lib/workspaceRoute";
import externalServicesRoutes from "@/ui/routes/workspace/external-services";
import iconRoutes from "@/ui/routes/workspace/external-services/icon";
import linksRoutes from "@/ui/routes/workspace/external-services/links";
import type { Workspace, WorkspaceAccess } from "@/ui/types";

type LinkMachine = { id: number; name: string; services: LinkableService[] };

type Props = RailwayPageProps & {
    workspace: Workspace;
    service: ExternalServiceRow;
    /** How to sign in to it, for the edit dialog; null for people who can't change it. */
    login: ExternalLogin | null;
    kinds: string[];
    /** Deferred: each machine and the services on it, for the Link dialog. */
    machines?: LinkMachine[];
};

const pickerClass =
    "flex h-[30px] w-full cursor-pointer items-center gap-2 rounded-[7px] border-[0.5px] border-edge-card bg-surface-field px-2.5 text-left text-[13px]/5 text-fg-primary shadow-field outline-none focus-visible:border-[rgba(51,97,255,0.7)] disabled:cursor-default disabled:text-fg-faint";

function LinkServiceDialog({
    open,
    onOpenChange,
    workspaceSlug,
    service,
    machines,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    workspaceSlug: string;
    service: ExternalServiceRow;
    machines: LinkMachine[] | undefined;
}) {
    const [machineId, setMachineId] = useState<number | null>(null);
    const [identity, setIdentity] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useWatch(open, (value) => {
        if (!value) return;
        setMachineId(null);
        setIdentity(null);
        setError(null);
    });

    const machine = machines?.find((m) => m.id === machineId) ?? null;
    const taken = new Set(
        service.links
            .filter((link) => link.machine.id === machineId)
            .map((link) => link.service),
    );
    const choices = (machine?.services ?? []).filter((s) => !taken.has(s.id));
    const picked = choices.find((s) => s.id === identity) ?? null;

    function submit(e: FormEvent): void {
        e.preventDefault();
        if (machineId === null || identity === null) return;
        setSaving(true);
        router.post(
            onWorkspace(
                linksRoutes.store({
                    workspace: workspaceSlug,
                    externalService: service.id,
                }),
            ).url,
            { machine_id: machineId, service: identity },
            {
                preserveScroll: true,
                only: ["service"],
                onSuccess: () => onOpenChange(false),
                onError: (errors) =>
                    setError(
                        Object.values(errors)[0] ??
                            trans("That didn’t save. Try again."),
                    ),
                onFinish: () => setSaving(false),
            },
        );
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[440px]"
                showCloseButton={false}
            >
                <form className="flex flex-col" onSubmit={submit}>
                    <div className="flex flex-col gap-0.5 pt-[18px] pr-4 pb-4 pl-5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">
                            {trans("Link a service to :name", {
                                name: service.name,
                            })}
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                "The machine’s readme draws the link in its wiring.",
                            )}
                        </DialogDescription>
                    </div>
                    <div className="flex flex-col gap-3.5 px-5 pb-[18px]">
                        {machines === undefined ? (
                            <p className="animate-pulse text-[13px]/5 text-fg-faint">
                                {trans("Loading…")}
                            </p>
                        ) : machines.length === 0 ? (
                            <p className="text-[13px]/5 text-fg-muted">
                                {trans("There are no machines to link yet.")}
                            </p>
                        ) : (
                            <>
                                <div className="flex flex-col gap-1.5">
                                    <span className="text-[13px]/5 text-fg-primary">
                                        {trans("Machine")}
                                    </span>
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <button
                                                type="button"
                                                className={pickerClass}
                                            >
                                                <FilledIcon
                                                    name="machines-fill"
                                                    size={14}
                                                    className="text-fg-muted"
                                                />
                                                <span className="grow truncate">
                                                    {machine?.name ??
                                                        trans("Pick a machine")}
                                                </span>
                                                <FilledIcon
                                                    name="chevron-down"
                                                    size={12}
                                                    className="text-fg-muted"
                                                />
                                            </button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent
                                            className="ds-modal max-h-[50svh] min-w-56 overflow-y-auto font-ui"
                                            align="start"
                                        >
                                            {machines.map((option) => (
                                                <DropdownMenuItem
                                                    key={option.id}
                                                    onSelect={() => {
                                                        setMachineId(option.id);
                                                        setIdentity(null);
                                                    }}
                                                >
                                                    <span className="truncate">
                                                        {option.name}
                                                    </span>
                                                    {machineId === option.id ? (
                                                        <Check className="ml-auto size-3.5" />
                                                    ) : null}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <span className="text-[13px]/5 text-fg-primary">
                                        {trans("Service")}
                                    </span>
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <button
                                                type="button"
                                                className={pickerClass}
                                                disabled={machine === null}
                                            >
                                                {picked ? (
                                                    <BrandLogo
                                                        name={picked.logo}
                                                        src={picked.iconUrl}
                                                        size={14}
                                                    />
                                                ) : null}
                                                <span className="grow truncate">
                                                    {picked?.name ??
                                                        (machine !== null &&
                                                        choices.length === 0
                                                            ? trans(
                                                                  "Nothing else to link here",
                                                              )
                                                            : trans(
                                                                  "Pick a service",
                                                              ))}
                                                </span>
                                                <FilledIcon
                                                    name="chevron-down"
                                                    size={12}
                                                    className="text-fg-muted"
                                                />
                                            </button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent
                                            className="ds-modal max-h-[50svh] min-w-56 overflow-y-auto font-ui"
                                            align="start"
                                        >
                                            {choices.map((option) => (
                                                <DropdownMenuItem
                                                    key={option.id}
                                                    onSelect={() =>
                                                        setIdentity(option.id)
                                                    }
                                                >
                                                    <BrandLogo
                                                        name={option.logo}
                                                        src={option.iconUrl}
                                                        size={14}
                                                    />
                                                    <span className="truncate">
                                                        {option.name}
                                                    </span>
                                                    {identity === option.id ? (
                                                        <Check className="ml-auto size-3.5" />
                                                    ) : null}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </div>
                            </>
                        )}
                        {error ? (
                            <p className="text-[12px]/4 text-status-down">
                                {error}
                            </p>
                        ) : null}
                    </div>
                    <div className="flex items-center gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <span className="grow" />
                        <DashButton
                            label={trans("Cancel")}
                            onClick={() => onOpenChange(false)}
                        />
                        <DashButton
                            type="submit"
                            variant="primary"
                            label={trans("Link")}
                            loading={saving}
                            disabled={machineId === null || identity === null}
                        />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export default function ExternalServiceShow({
    workspace,
    service,
    login,
    machines,
    railway,
    railwayDeployments,
    railwayLimits,
    railwayHistory,
    railwayRange,
}: Props) {
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage =
        page.props.workspaceAccess?.permissions.includes("manage-machines") ??
        false;

    const [editing, setEditing] = useState(false);
    const [linking, setLinking] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [unlinking, setUnlinking] = useState<number | null>(null);

    // Imported from Railway: `railwayRange` is set (and `railway` loads deferred); null otherwise.
    const imported = railwayRange !== null && railwayRange !== undefined;
    const range = railwayRange ?? RAILWAY_DEFAULT_RANGE;
    const railwayActions = useRailwayActions(workspace.slug, service.id);
    const busy = railwayActions.busy;
    // Changes go through the account's token, so they're off while Railway refuses it.
    const writable =
        !!railway?.can.manage &&
        railway.integration !== null &&
        !railway.integration.failing;
    const [stopping, setStopping] = useState(false);
    const [stopError, setStopError] = useState<string | null>(null);
    const [resizing, setResizing] = useState(false);
    const [deletingAtRailway, setDeletingAtRailway] = useState(false);
    const [loadingHistory, setLoadingHistory] = useState(false);

    // What the timers read: the state of the latest render.
    const pollProps = railwayPollProps(railway, railwayDeployments);
    const latest = useRef({ busy, loadingHistory, pollProps });
    useEffect(() => {
        latest.current = { busy, loadingHistory, pollProps };
    });

    // What the last sync saw (and the status in the title, which follows it), read again every
    // 10 seconds while something deploys and every minute otherwise, with the deployments only
    // while something deploys: the rest costs Railway requests. On coming back to the tab when
    // a read is due.
    const pollEvery = railwayPollEvery(railway, railwayDeployments);
    useEffect(() => {
        if (!imported) return;
        let readAt = Date.now();
        function read(): void {
            if (
                document.visibilityState !== "visible" ||
                latest.current.busy !== null
            )
                return;
            readAt = Date.now();
            router.reload({ only: latest.current.pollProps });
        }
        function onVisible(): void {
            if (Date.now() - readAt >= pollEvery) read();
        }
        const timer = setInterval(read, pollEvery);
        document.addEventListener("visibilitychange", onVisible);

        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [imported, pollEvery]);

    // The history is only sent when asked for: once the page is up, then every five minutes for
    // the short ranges while the tab is visible.
    useEffect(() => {
        if (!imported || railwayHistory) return;
        router.reload({
            only: ["railwayHistory", "railwayRange"],
            onStart: () => setLoadingHistory(true),
            onFinish: () => setLoadingHistory(false),
        });
        // Once on mount; the range picker asks for the others.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!imported || !railwayHistoryRefreshes(range)) return;
        const timer = setInterval(() => {
            if (
                document.visibilityState !== "visible" ||
                latest.current.loadingHistory ||
                latest.current.busy !== null
            )
                return;
            router.reload({ only: ["railwayHistory"] });
        }, RAILWAY_HISTORY_EVERY);

        return () => clearInterval(timer);
    }, [imported, range]);

    function loadHistory(next: RailwayRange): void {
        router.get(
            window.location.pathname,
            { range: next },
            {
                only: ["railwayHistory", "railwayRange"],
                preserveState: true,
                preserveScroll: true,
                replace: true,
                onStart: () => setLoadingHistory(true),
                onFinish: () => setLoadingHistory(false),
            },
        );
    }

    function openStop(): void {
        setStopError(null);
        setStopping(true);
    }

    function stop(): void {
        setStopError(null);
        railwayActions.run("stop", {
            onSuccess: () => setStopping(false),
            onError: setStopError,
        });
    }

    const status = externalRowStatus(service);
    const host = hostAddress(service);
    const address = webAddress(service.url);
    const iconUrl = onWorkspace(
        iconRoutes.update({
            workspace: workspace.slug,
            externalService: service.id,
        }),
    ).url;

    function unlink(linkId: number): void {
        setUnlinking(linkId);
        router.delete(
            onWorkspace(
                linksRoutes.destroy({
                    workspace: workspace.slug,
                    externalService: service.id,
                    link: linkId,
                }),
            ).url,
            {
                preserveScroll: true,
                only: ["service"],
                onFinish: () => setUnlinking(null),
            },
        );
    }

    function remove(): void {
        router.delete(
            onWorkspace(
                externalServicesRoutes.destroy({
                    workspace: workspace.slug,
                    externalService: service.id,
                }),
            ).url,
            {
                onError: () =>
                    toast.error(trans("That didn’t delete. Try again.")),
            },
        );
    }

    return (
        <>
            <Head title={service.name} />

            <DashHeader
                crumbs={[
                    {
                        label: trans("Services"),
                        href: workspacePath("/services"),
                    },
                    { label: service.name },
                ]}
                actions={
                    canManage || railway ? (
                        <>
                            {railway ? (
                                <RailwayHeaderActions
                                    overview={railway}
                                    writable={writable}
                                    busy={busy}
                                    onRun={(action) =>
                                        railwayActions.run(action)
                                    }
                                    onStop={openStop}
                                    onResize={() => setResizing(true)}
                                />
                            ) : null}
                            {canManage ? (
                                <>
                                    <DashButton
                                        label={trans("Link a service")}
                                        onClick={() => setLinking(true)}
                                    />
                                    <DashButton
                                        label={trans("Edit")}
                                        onClick={() => setEditing(true)}
                                    />
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <DashButton
                                                icon={Ellipsis}
                                                aria-label={trans(
                                                    "More actions",
                                                )}
                                                title={trans("More actions")}
                                            />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent
                                            className="ds-modal min-w-48 font-ui"
                                            align="end"
                                        >
                                            {railway && writable ? (
                                                <DropdownMenuItem
                                                    variant="destructive"
                                                    className="text-status-down!"
                                                    onSelect={() =>
                                                        setDeletingAtRailway(
                                                            true,
                                                        )
                                                    }
                                                >
                                                    {trans(
                                                        "Delete at Railway…",
                                                    )}
                                                </DropdownMenuItem>
                                            ) : null}
                                            <DropdownMenuItem
                                                variant="destructive"
                                                className="text-status-down!"
                                                onSelect={() =>
                                                    setRemoving(true)
                                                }
                                            >
                                                {trans(
                                                    "Delete external service",
                                                )}
                                            </DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </>
                            ) : null}
                        </>
                    ) : undefined
                }
            />

            <div className="flex flex-col gap-6 px-5 pt-7 pb-8 md:px-8">
                <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] border-[0.5px] border-edge-strong bg-surface-badge shadow-tile dark:border-[#383838]">
                        <ExternalLogo
                            logo={service.logo}
                            iconUrl={service.iconUrl}
                            kind={service.kind}
                            size={22}
                        />
                    </span>
                    <div className="flex min-w-0 flex-col gap-0.5">
                        <h1 className="truncate text-[20px]/7 font-medium tracking-[-0.015em] text-fg-primary">
                            {service.name}
                        </h1>
                        <p className="flex flex-wrap items-center gap-x-1.5 text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">
                            <span className="flex items-center gap-1.5">
                                <span
                                    className={cn(
                                        "size-1.5 rounded-full",
                                        status.dot,
                                    )}
                                    aria-hidden="true"
                                />
                                <span className={status.tone}>
                                    {status.label}
                                </span>
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{externalSubtitle(service)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{trans("Not on your machines")}</span>
                            {host ? (
                                <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-ui-mono text-[12px]/4">
                                        {host}
                                    </span>
                                </>
                            ) : null}
                            {service.url ? (
                                <>
                                    <span aria-hidden="true">·</span>
                                    {address ? (
                                        <a
                                            href={address}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="font-ui-mono text-[12px]/4 hover:text-fg-secondary hover:underline hover:underline-offset-4"
                                        >
                                            {service.url}
                                        </a>
                                    ) : (
                                        <span className="font-ui-mono text-[12px]/4">
                                            {service.url}
                                        </span>
                                    )}
                                </>
                            ) : null}
                        </p>
                    </div>
                </div>

                {service.status === "unknown" && !imported ? (
                    <p className="dash-card px-[18px] py-3 text-[13px]/5 text-fg-secondary">
                        {trans(
                            "Nothing checks this service yet, so its status is unknown. It still shows in Services and in the wiring.",
                        )}
                    </p>
                ) : null}

                {imported ? (
                    <div className="flex flex-col gap-4">
                        {railway?.can.manage && railway.integration?.failing ? (
                            <div
                                className="dash-card flex flex-wrap items-center justify-between gap-3 px-[18px] py-3"
                                role="status"
                            >
                                <p className="flex min-w-0 items-start gap-2 text-[13px]/5 text-fg-secondary">
                                    <span
                                        className="mt-[7px] size-1.5 shrink-0 rounded-full bg-status-down"
                                        aria-hidden="true"
                                    />
                                    <span>
                                        {trans(
                                            "Railway stopped taking the token of :account, so changes from here are off until you connect it again.",
                                            {
                                                account:
                                                    railway.integration.label,
                                            },
                                        )}
                                    </span>
                                </p>
                                <DashButton
                                    size="sm"
                                    href={railway.integration.href}
                                    label={railway.integration.label}
                                />
                            </div>
                        ) : null}
                        <RailwaySummary
                            overview={railway ?? undefined}
                            limits={railwayLimits ?? undefined}
                            domainAction={
                                railway &&
                                writable &&
                                !hasRailwayDomain(
                                    railway.details?.domains ?? [],
                                ) ? (
                                    <RailwayDomainButton
                                        workspaceSlug={workspace.slug}
                                        serviceId={service.id}
                                        disabled={busy !== null}
                                    />
                                ) : undefined
                            }
                        />
                        <RailwayUsage
                            history={railwayHistory}
                            range={range}
                            loading={loadingHistory}
                            limits={railwayLimits?.limits ?? null}
                            volumes={railway?.details?.volumes ?? []}
                            onRange={loadHistory}
                        />
                        <RailwayDeploymentsTray
                            workspaceSlug={workspace.slug}
                            serviceId={service.id}
                            serviceName={service.name}
                            deployments={railwayDeployments}
                            canManage={railway?.can.manage ?? false}
                            writable={writable}
                            busy={busy}
                            onRun={railwayActions.run}
                        />
                    </div>
                ) : null}

                <section
                    className="flex flex-col gap-3"
                    aria-label={trans("Used by")}
                >
                    <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">
                        {trans("Used by")}
                    </h2>
                    {service.links.length === 0 ? (
                        <p className="dash-card px-[18px] py-3 text-[13px]/5 text-fg-muted">
                            {trans(
                                "No service on your machines is linked to it yet. Link one here or from a machine’s readme.",
                            )}
                        </p>
                    ) : (
                        <DashTable
                            head={
                                <>
                                    <DashTh
                                        first
                                        fill
                                        lead={
                                            <FilledIcon
                                                name="layers-fill"
                                                className="-mr-1 text-fg-muted"
                                            />
                                        }
                                    >
                                        {trans("Service")}
                                    </DashTh>
                                    <DashTh icon="machines-fill" width={200}>
                                        {trans("Machine")}
                                    </DashTh>
                                    <DashTh width={110} className="border-r-0!">
                                        <span className="sr-only">
                                            {trans("Actions")}
                                        </span>
                                    </DashTh>
                                </>
                            }
                        >
                            {service.links.map((link) => (
                                <DashTr key={link.id}>
                                    <DashTd first height={44}>
                                        {link.href ? (
                                            <Link
                                                href={link.href}
                                                className="truncate tracking-[-0.005em] text-fg-primary hover:underline hover:underline-offset-4"
                                            >
                                                {link.name}
                                            </Link>
                                        ) : (
                                            <span className="truncate tracking-[-0.005em] text-fg-muted">
                                                {link.name}
                                            </span>
                                        )}
                                        {!link.present ? (
                                            <span className="ml-2 text-[12px]/4 text-fg-muted">
                                                {trans("Not running now")}
                                            </span>
                                        ) : null}
                                    </DashTd>
                                    <DashTd height={44}>
                                        <Link
                                            href={workspacePath(
                                                `/machines/${link.machine.id}`,
                                            )}
                                            className="truncate tracking-[-0.005em] text-fg-secondary hover:underline hover:underline-offset-4"
                                        >
                                            {link.machine.name}
                                        </Link>
                                    </DashTd>
                                    <DashTd height={44} className="border-r-0!">
                                        {canManage ? (
                                            <DashButton
                                                size="sm"
                                                label={trans("Unlink")}
                                                loading={unlinking === link.id}
                                                disabled={unlinking !== null}
                                                onClick={() => unlink(link.id)}
                                            />
                                        ) : null}
                                    </DashTd>
                                </DashTr>
                            ))}
                        </DashTable>
                    )}
                </section>

                {service.notes ? (
                    <DashTray icon="docs-fill" title={trans("Notes")}>
                        <p className="px-4 py-3.5 text-[13px]/5 whitespace-pre-line text-fg-secondary">
                            {service.notes}
                        </p>
                    </DashTray>
                ) : null}

                {canManage ? (
                    <DashTray icon="settings-fill" title={trans("Icon")}>
                        <div className="px-4 py-3.5">
                            <ImageUploadField
                                field="icon"
                                maxSize="2 MB"
                                label={trans("Icon")}
                                hideLabel
                                imageUrl={service.iconUrl}
                                fallback={service.name.charAt(0).toUpperCase()}
                                uploadUrl={iconUrl}
                                removeUrl={iconUrl}
                                hint={trans(
                                    "Shown instead of the logo, here, in Services and in the wiring.",
                                )}
                            />
                        </div>
                    </DashTray>
                ) : null}
            </div>

            <ExternalServiceDialog
                open={editing}
                onOpenChange={setEditing}
                workspaceSlug={workspace.slug}
                service={service}
                login={login}
            />
            <LinkServiceDialog
                open={linking}
                onOpenChange={setLinking}
                workspaceSlug={workspace.slug}
                service={service}
                machines={machines}
            />
            {railway?.can.manage ? (
                <>
                    <RailwayConfirmDialog
                        open={stopping}
                        onOpenChange={setStopping}
                        title={trans("Stop :name?", { name: service.name })}
                        description={trans(
                            "Railway stops the deployment it runs now, so :name is down until you redeploy it.",
                            { name: service.name },
                        )}
                        confirmLabel={trans("Stop")}
                        danger
                        loading={busy === "stop"}
                        disabled={
                            !writable || (busy !== null && busy !== "stop")
                        }
                        error={stopError}
                        onConfirm={stop}
                    />
                    <RailwayResizeDialog
                        open={resizing}
                        onOpenChange={setResizing}
                        name={service.name}
                        overview={railway}
                        limits={railwayLimits ?? undefined}
                        writable={writable}
                        busy={busy}
                        onResize={railwayActions.resize}
                    />
                    <RailwayDeleteDialog
                        open={deletingAtRailway}
                        onOpenChange={setDeletingAtRailway}
                        workspaceSlug={workspace.slug}
                        serviceId={service.id}
                        name={service.name}
                        project={railway.project.name}
                    />
                </>
            ) : null}

            <Dialog open={removing} onOpenChange={setRemoving}>
                <DialogContent className="gap-0 p-0 font-ui sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-[15px]/6 font-medium text-fg-primary">
                            {trans("Delete :name?", { name: service.name })}
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                "It leaves Services and every machine’s wiring, with its links. Nothing changes at the service itself.",
                            )}
                        </DialogDescription>
                    </div>
                    <div className="dash-card-footer gap-2">
                        <DashButton
                            label={trans("Cancel")}
                            onClick={() => setRemoving(false)}
                        />
                        <DashButton
                            variant="danger"
                            label={trans("Delete external service")}
                            onClick={remove}
                        />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
