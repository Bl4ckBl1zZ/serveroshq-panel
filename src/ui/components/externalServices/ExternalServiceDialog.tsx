/** Add an external service, or change one: its name, kind, provider, logo, address and notes. */
import { Check } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import DashButton from "@/ui/components/dash/DashButton";
import FilledIcon from "@/ui/components/icons/FilledIcon";
import ExternalLogo from "@/ui/components/externalServices/ExternalLogo";
import {
    EXTERNAL_LOGOS,
    externalLogoTitle,
} from "@/ui/components/externalServices/externalLogos";
import {
    EXTERNAL_KINDS,
    kindIcon,
    kindLabel,
} from "@/ui/components/externalServices/externalServices";
import type { ExternalServiceRow } from "@/ui/components/externalServices/externalServices";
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
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/ui/components/ui/dropdown-menu";
import { useWatch } from "@/ui/lib/hooks";
import { trans } from "@/ui/lib/i18n";
import { useForm } from "@/ui/lib/inertia";
import { onWorkspace } from "@/ui/lib/workspaceRoute";
import externalServicesRoutes from "@/ui/routes/workspace/external-services";

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    workspaceSlug: string;
    /** The service to change; without one, the dialog adds a new one. */
    service?: ExternalServiceRow | null;
    onSaved?: () => void;
};

const fieldClass =
    "h-[30px] w-full rounded-[7px] border-[0.5px] border-edge-card bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)] focus:shadow-[0_0_0_3px_rgba(51,97,255,0.25)]";

const pickerClass =
    "flex h-[30px] w-full cursor-pointer items-center gap-2 rounded-[7px] border-[0.5px] border-edge-card bg-surface-field px-2.5 text-left text-[13px]/5 text-fg-primary shadow-field outline-none focus-visible:border-[rgba(51,97,255,0.7)] focus-visible:shadow-[0_0_0_3px_rgba(51,97,255,0.25)]";

function Field({
    label,
    hint,
    error,
    children,
}: {
    label: string;
    hint?: string;
    error?: string;
    children: ReactNode;
}) {
    return (
        <div className="flex flex-col gap-1.5">
            <span className="text-[13px]/5 text-fg-primary">{label}</span>
            {children}
            {error ? (
                <span className="text-[12px]/4 text-status-down">{error}</span>
            ) : hint ? (
                <span className="text-[12px]/4 text-fg-muted">{hint}</span>
            ) : null}
        </div>
    );
}

function blank(service: ExternalServiceRow | null | undefined) {
    return {
        name: service?.name ?? "",
        kind: service?.kind ?? "database",
        provider: service?.provider ?? "",
        logo: service?.logo ?? "",
        url: service?.url ?? "",
        notes: service?.notes ?? "",
    };
}

export default function ExternalServiceDialog({
    open,
    onOpenChange,
    workspaceSlug,
    service = null,
    onSaved,
}: Props) {
    const form = useForm(blank(service));

    useWatch(open, (value) => {
        if (value) {
            form.setData(blank(service));
            form.clearErrors();
        }
    });

    function submit(e: FormEvent): void {
        e.preventDefault();
        const options = {
            preserveScroll: true,
            onSuccess: () => {
                onOpenChange(false);
                onSaved?.();
            },
        };
        if (service) {
            form.put(
                onWorkspace(
                    externalServicesRoutes.update({
                        workspace: workspaceSlug,
                        externalService: service.id,
                    }),
                ).url,
                options,
            );
        } else {
            form.post(
                onWorkspace(
                    externalServicesRoutes.store({ workspace: workspaceSlug }),
                ).url,
                options,
            );
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[500px]"
                showCloseButton={false}
            >
                <form className="flex flex-col" onSubmit={submit}>
                    <div className="flex flex-col gap-0.5 pt-[18px] pr-4 pb-4 pl-5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">
                            {service
                                ? trans("Edit :name", { name: service.name })
                                : trans("Add an external service")}
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                "Something your apps use that doesn’t run on one of your machines, like a managed database or object storage.",
                            )}
                        </DialogDescription>
                    </div>

                    <div className="flex flex-col gap-3.5 px-5 pb-[18px]">
                        <Field label={trans("Name")} error={form.errors.name}>
                            <input
                                value={form.data.name}
                                onChange={(e) =>
                                    form.setData("name", e.target.value)
                                }
                                autoFocus
                                maxLength={80}
                                placeholder={trans("Main database")}
                                className={fieldClass}
                            />
                        </Field>

                        <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                            <Field
                                label={trans("Kind")}
                                error={form.errors.kind}
                            >
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            className={pickerClass}
                                        >
                                            <FilledIcon
                                                name={kindIcon(form.data.kind)}
                                                size={14}
                                                className="text-fg-muted"
                                            />
                                            <span className="grow truncate">
                                                {kindLabel(form.data.kind)}
                                            </span>
                                            <FilledIcon
                                                name="chevron-down"
                                                size={12}
                                                className="text-fg-muted"
                                            />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent
                                        className="ds-modal min-w-44 font-ui"
                                        align="start"
                                    >
                                        {EXTERNAL_KINDS.map((kind) => (
                                            <DropdownMenuItem
                                                key={kind}
                                                onSelect={() =>
                                                    form.setData("kind", kind)
                                                }
                                            >
                                                <FilledIcon
                                                    name={kindIcon(kind)}
                                                    size={14}
                                                    className="text-fg-muted"
                                                />
                                                {kindLabel(kind)}
                                                {form.data.kind === kind ? (
                                                    <Check className="ml-auto size-3.5" />
                                                ) : null}
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </Field>

                            <Field
                                label={trans("Logo")}
                                error={form.errors.logo}
                            >
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            className={pickerClass}
                                        >
                                            <ExternalLogo
                                                logo={form.data.logo || null}
                                                kind={form.data.kind}
                                                size={14}
                                            />
                                            <span className="grow truncate">
                                                {form.data.logo
                                                    ? externalLogoTitle(
                                                          form.data.logo,
                                                      )
                                                    : trans("Kind icon")}
                                            </span>
                                            <FilledIcon
                                                name="chevron-down"
                                                size={12}
                                                className="text-fg-muted"
                                            />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent
                                        className="ds-modal max-h-[50svh] min-w-48 overflow-y-auto font-ui"
                                        align="start"
                                    >
                                        <DropdownMenuItem
                                            onSelect={() =>
                                                form.setData("logo", "")
                                            }
                                        >
                                            <FilledIcon
                                                name={kindIcon(form.data.kind)}
                                                size={14}
                                                className="text-fg-muted"
                                            />
                                            {trans("Kind icon")}
                                            {form.data.logo === "" ? (
                                                <Check className="ml-auto size-3.5" />
                                            ) : null}
                                        </DropdownMenuItem>
                                        <DropdownMenuSeparator />
                                        {EXTERNAL_LOGOS.map((logo) => (
                                            <DropdownMenuItem
                                                key={logo}
                                                onSelect={() =>
                                                    form.setData("logo", logo)
                                                }
                                            >
                                                <ExternalLogo
                                                    logo={logo}
                                                    kind={form.data.kind}
                                                    size={14}
                                                />
                                                {externalLogoTitle(logo)}
                                                {form.data.logo === logo ? (
                                                    <Check className="ml-auto size-3.5" />
                                                ) : null}
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </Field>
                        </div>

                        <Field
                            label={trans("Provider")}
                            hint={trans(
                                "Optional. Who runs it, like Cloudflare R2 or PlanetScale.",
                            )}
                            error={form.errors.provider}
                        >
                            <input
                                value={form.data.provider}
                                onChange={(e) =>
                                    form.setData("provider", e.target.value)
                                }
                                maxLength={80}
                                placeholder={trans("Optional")}
                                className={fieldClass}
                            />
                        </Field>

                        <Field
                            label={trans("Address")}
                            hint={trans(
                                "Optional. A URL or a host, like db.example.com:5432. Only shown here, ServerOS doesn’t connect to it.",
                            )}
                            error={form.errors.url}
                        >
                            <input
                                value={form.data.url}
                                onChange={(e) =>
                                    form.setData("url", e.target.value)
                                }
                                maxLength={2048}
                                spellCheck={false}
                                autoComplete="off"
                                placeholder="https://"
                                className={`${fieldClass} font-ui-mono text-[12px]/4`}
                            />
                        </Field>

                        <Field label={trans("Notes")} error={form.errors.notes}>
                            <textarea
                                value={form.data.notes}
                                onChange={(e) =>
                                    form.setData("notes", e.target.value)
                                }
                                rows={3}
                                maxLength={2000}
                                placeholder={trans("Optional")}
                                className="min-h-[68px] resize-none rounded-[8px] border-[0.5px] border-edge-field bg-surface-field px-2.5 py-2 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)] focus:shadow-[0_0_0_3px_rgba(51,97,255,0.25)]"
                            />
                        </Field>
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
                            label={service ? trans("Save") : trans("Add")}
                            loading={form.processing}
                            disabled={!form.data.name.trim()}
                        />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
