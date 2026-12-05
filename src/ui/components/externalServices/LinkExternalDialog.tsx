/** From a machine readme: pick a service on the machine, then tick the external services it uses. */
import { Check } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import BrandLogo from "@/ui/components/dash/BrandLogo";
import DashButton from "@/ui/components/dash/DashButton";
import FilledIcon from "@/ui/components/icons/FilledIcon";
import ExternalLogo from "@/ui/components/externalServices/ExternalLogo";
import { externalSubtitle } from "@/ui/components/externalServices/externalServices";
import type { MachineExternals } from "@/ui/components/externalServices/externalServices";
import { Checkbox } from "@/ui/components/ui/checkbox";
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
import { useWatch } from "@/ui/lib/hooks";
import { trans } from "@/ui/lib/i18n";
import { Link, router } from "@/ui/lib/inertia";
import { toast } from "@/ui/lib/toast";
import { onWorkspace, workspacePath } from "@/ui/lib/workspaceRoute";
import externalLinksRoutes from "@/ui/routes/workspace/machines/external-links";

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    workspaceSlug: string;
    machineId: number;
    machineName: string;
    externals: MachineExternals;
};

/** The external services one service on the machine uses now. */
function linkedTo(externals: MachineExternals, service: string): number[] {
    return externals.linked
        .filter((row) => row.links.some((link) => link.service === service))
        .map((row) => row.id);
}

export default function LinkExternalDialog({
    open,
    onOpenChange,
    workspaceSlug,
    machineId,
    machineName,
    externals,
}: Props) {
    const [service, setService] = useState<string | null>(null);
    const [chosen, setChosen] = useState<number[]>([]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function pick(id: string): void {
        setService(id);
        setChosen(linkedTo(externals, id));
        setError(null);
    }

    useWatch(open, (value) => {
        if (!value) return;
        const first = externals.services[0]?.id ?? null;
        setService(first);
        setChosen(first === null ? [] : linkedTo(externals, first));
        setError(null);
    });

    const current = externals.services.find((s) => s.id === service) ?? null;

    function toggle(id: number, on: boolean): void {
        setChosen((list) =>
            on
                ? [...new Set([...list, id])]
                : list.filter((item) => item !== id),
        );
    }

    function submit(e: FormEvent): void {
        e.preventDefault();
        if (service === null) return;
        setSaving(true);
        router.put(
            onWorkspace(
                externalLinksRoutes.update({
                    workspace: workspaceSlug,
                    machine: machineId,
                }),
            ).url,
            { service, external_services: chosen },
            {
                preserveScroll: true,
                preserveState: true,
                only: ["externalServices", "readme"],
                onSuccess: () => {
                    onOpenChange(false);
                    toast.success(
                        trans("Saved what :name uses.", {
                            name: current?.name ?? service,
                        }),
                    );
                },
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
                className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[480px]"
                showCloseButton={false}
            >
                <form className="flex flex-col" onSubmit={submit}>
                    <div className="flex flex-col gap-0.5 pt-[18px] pr-4 pb-4 pl-5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">
                            {trans("Link external services")}
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                "Pick a service on :name and tick what it uses outside your machines. The wiring draws them on the right.",
                                { name: machineName },
                            )}
                        </DialogDescription>
                    </div>

                    <div className="flex flex-col gap-3.5 px-5 pb-[18px]">
                        {externals.services.length === 0 ? (
                            <p className="text-[13px]/5 text-fg-muted">
                                {trans(
                                    "ServerOS hasn’t found any services on :name yet.",
                                    { name: machineName },
                                )}
                            </p>
                        ) : (
                            <div className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 text-fg-primary">
                                    {trans("Service")}
                                </span>
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            className="flex h-[30px] w-full cursor-pointer items-center gap-2 rounded-[7px] border-[0.5px] border-edge-card bg-surface-field px-2.5 text-left text-[13px]/5 text-fg-primary shadow-field outline-none focus-visible:border-[rgba(51,97,255,0.7)]"
                                        >
                                            {current ? (
                                                <BrandLogo
                                                    name={current.logo}
                                                    src={current.iconUrl}
                                                    size={14}
                                                />
                                            ) : null}
                                            <span className="grow truncate">
                                                {current?.name ??
                                                    trans("Pick a service")}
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
                                        {externals.services.map((option) => (
                                            <DropdownMenuItem
                                                key={option.id}
                                                onSelect={() => pick(option.id)}
                                            >
                                                <BrandLogo
                                                    name={option.logo}
                                                    src={option.iconUrl}
                                                    size={14}
                                                />
                                                <span className="truncate">
                                                    {option.name}
                                                </span>
                                                {service === option.id ? (
                                                    <Check className="ml-auto size-3.5" />
                                                ) : null}
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </div>
                        )}

                        {externals.options.length === 0 ? (
                            <p className="text-[13px]/5 text-fg-muted">
                                {trans("There are no external services yet.")}{" "}
                                <Link
                                    href={workspacePath("/services")}
                                    className="font-medium text-dash-blue hover:underline hover:underline-offset-4"
                                >
                                    {trans("Add one on the Services page")}
                                </Link>
                            </p>
                        ) : current ? (
                            <div className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 text-fg-primary">
                                    {trans(":name uses", {
                                        name: current.name,
                                    })}
                                </span>
                                <ul className="flex max-h-[280px] flex-col overflow-y-auto rounded-[10px] border-[0.5px] border-edge-card bg-surface-card">
                                    {externals.options.map((option) => (
                                        <li
                                            key={option.id}
                                            className="border-b-[0.5px] border-edge-row last:border-b-0"
                                        >
                                            <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2">
                                                <Checkbox
                                                    checked={chosen.includes(
                                                        option.id,
                                                    )}
                                                    onCheckedChange={(value) =>
                                                        toggle(
                                                            option.id,
                                                            value === true,
                                                        )
                                                    }
                                                />
                                                <ExternalLogo
                                                    logo={option.logo}
                                                    iconUrl={option.iconUrl}
                                                    kind={option.kind}
                                                    size={16}
                                                />
                                                <span className="flex min-w-0 flex-col">
                                                    <span className="truncate text-[13px]/5 text-fg-primary">
                                                        {option.name}
                                                    </span>
                                                    <span className="truncate text-[12px]/4 text-fg-muted">
                                                        {externalSubtitle(
                                                            option,
                                                        )}
                                                    </span>
                                                </span>
                                            </label>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ) : null}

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
                            label={trans("Save")}
                            loading={saving}
                            disabled={
                                service === null ||
                                externals.options.length === 0
                            }
                        />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
