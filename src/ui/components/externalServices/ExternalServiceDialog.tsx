/**
 * Add an external service, or change one: its name, kind, provider, logo, address and notes,
 * and how to sign in to it (loginKind() says which fields a kind shows). A saved password or
 * secret key is never sent back: left blank, it stays as it is.
 */
import { Check } from "lucide-react";
import { useId } from "react";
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
    kindPort,
    loginKind,
} from "@/ui/components/externalServices/externalServices";
import type {
    ExternalLogin,
    ExternalServiceRow,
} from "@/ui/components/externalServices/externalServices";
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
    /** How the service is signed in to now, when changing one. */
    login?: ExternalLogin | null;
    onSaved?: () => void;
};

const fieldClass =
    "h-[30px] w-full rounded-[7px] border-[0.5px] border-edge-card bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)] focus:shadow-[0_0_0_3px_rgba(51,97,255,0.25)]";

const pickerClass =
    "flex h-[30px] w-full cursor-pointer items-center gap-2 rounded-[7px] border-[0.5px] border-edge-card bg-surface-field px-2.5 text-left text-[13px]/5 text-fg-primary shadow-field outline-none focus-visible:border-[rgba(51,97,255,0.7)] focus-visible:shadow-[0_0_0_3px_rgba(51,97,255,0.25)]";

function Field({
    id,
    label,
    hint,
    error,
    action,
    children,
}: {
    /** The input's id, which the label names. */
    id?: string;
    label: string;
    hint?: string;
    error?: string;
    /** A small button at the end of the label's line. */
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <span className="flex items-center justify-between gap-2 text-[13px]/5 text-fg-primary">
                {id ? (
                    <label id={`${id}-label`} htmlFor={id}>
                        {label}
                    </label>
                ) : (
                    label
                )}
                {action}
            </span>
            {children}
            {error ? (
                <span className="text-[12px]/4 text-status-down">{error}</span>
            ) : hint ? (
                <span className="text-[12px]/4 text-fg-muted">{hint}</span>
            ) : null}
        </div>
    );
}

/** The data-* attributes that keep password managers out of a service's sign-in fields. */
const noAutofill = {
    "data-1p-ignore": "true",
    "data-lpignore": "true",
    "data-bwignore": "true",
};

function blank(
    service: ExternalServiceRow | null | undefined,
    login: ExternalLogin | null | undefined,
) {
    return {
        name: service?.name ?? "",
        kind: service?.kind ?? "database",
        provider: service?.provider ?? "",
        logo: service?.logo ?? "",
        url: service?.url ?? "",
        host: service?.host ?? "",
        port: String(service?.port ?? ""),
        username: login?.username ?? "",
        password: "",
        clear_password: false,
        access_key: login?.accessKey ?? "",
        secret_key: "",
        clear_secret_key: false,
        notes: service?.notes ?? "",
    };
}

function SecretField({
    id,
    label,
    saved,
    cleared,
    value,
    error,
    onChange,
    onClear,
}: {
    id: string;
    label: string;
    /** Whether one is saved already. */
    saved: boolean;
    cleared: boolean;
    value: string;
    error?: string;
    onChange: (value: string) => void;
    onClear: (cleared: boolean) => void;
}) {
    return (
        <Field
            id={id}
            label={label}
            error={error}
            hint={cleared ? trans("Removed when you save") : undefined}
            action={
                saved ? (
                    <button
                        type="button"
                        onClick={() => onClear(!cleared)}
                        aria-describedby={`${id}-label`}
                        className="-mx-1 -my-1 cursor-pointer rounded-[5px] px-1 py-1 text-[12px]/4 text-fg-muted hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                    >
                        {cleared ? trans("Undo") : trans("Remove")}
                    </button>
                ) : null
            }
        >
            <input
                id={id}
                type="password"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                disabled={cleared}
                maxLength={1000}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={
                    cleared
                        ? ""
                        : saved
                          ? trans("Unchanged")
                          : trans("Optional")
                }
                className={`${fieldClass} font-ui-mono text-[12px]/4 disabled:opacity-60`}
                {...noAutofill}
            />
        </Field>
    );
}

export default function ExternalServiceDialog({
    open,
    onOpenChange,
    workspaceSlug,
    service = null,
    login = null,
    onSaved,
}: Props) {
    const uid = useId();
    const form = useForm(blank(service, login));
    const signIn = loginKind(form.data.kind);
    const saved =
        service !== null &&
        ([service.host, service.port, login?.username, login?.accessKey].some(
            (value) => (value ?? null) !== null,
        ) ||
            login?.password === true ||
            login?.secretKey === true);
    // Saving with a kind that signs in another way (or not at all) removes what is saved.
    const dropsLogin =
        saved && service !== null && signIn !== loginKind(service.kind);

    useWatch(open, (value) => {
        if (value) {
            form.setData(blank(service, login));
            form.clearErrors();
        } else {
            form.setData((data) => ({ ...data, password: "", secret_key: "" }));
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
                        <Field
                            id={`${uid}-name`}
                            label={trans("Name")}
                            error={form.errors.name}
                        >
                            <input
                                id={`${uid}-name`}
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
                            id={`${uid}-provider`}
                            label={trans("Provider")}
                            hint={trans(
                                "Optional. Who runs it, like Cloudflare R2 or PlanetScale.",
                            )}
                            error={form.errors.provider}
                        >
                            <input
                                id={`${uid}-provider`}
                                value={form.data.provider}
                                onChange={(e) =>
                                    form.setData("provider", e.target.value)
                                }
                                maxLength={80}
                                placeholder={trans("Optional")}
                                className={fieldClass}
                            />
                        </Field>

                        {signIn === "server" ? (
                            <>
                                <div className="flex flex-col gap-1.5">
                                    <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
                                        <Field
                                            id={`${uid}-host`}
                                            label={trans("Host")}
                                        >
                                            <input
                                                id={`${uid}-host`}
                                                value={form.data.host}
                                                onChange={(e) =>
                                                    form.setData(
                                                        "host",
                                                        e.target.value,
                                                    )
                                                }
                                                maxLength={253}
                                                spellCheck={false}
                                                autoComplete="off"
                                                placeholder="10.0.0.5"
                                                aria-invalid={
                                                    form.errors.host
                                                        ? true
                                                        : undefined
                                                }
                                                className={`${fieldClass} font-ui-mono text-[12px]/4`}
                                            />
                                        </Field>
                                        <Field
                                            id={`${uid}-port`}
                                            label={trans("Port")}
                                        >
                                            <input
                                                id={`${uid}-port`}
                                                value={form.data.port}
                                                onChange={(e) =>
                                                    form.setData(
                                                        "port",
                                                        e.target.value
                                                            .replace(/\D/g, "")
                                                            .replace(
                                                                /^0+(?=\d)/,
                                                                "",
                                                            ),
                                                    )
                                                }
                                                inputMode="numeric"
                                                maxLength={5}
                                                autoComplete="off"
                                                placeholder={kindPort(
                                                    form.data.kind,
                                                )}
                                                aria-invalid={
                                                    form.errors.port
                                                        ? true
                                                        : undefined
                                                }
                                                className={`${fieldClass} font-ui-mono text-[12px]/4`}
                                            />
                                        </Field>
                                    </div>
                                    {/* Under both fields: the port's column is too narrow for a message. */}
                                    {form.errors.host || form.errors.port ? (
                                        <span className="text-[12px]/4 text-status-down">
                                            {[
                                                form.errors.host,
                                                form.errors.port,
                                            ]
                                                .filter(Boolean)
                                                .join(" ")}
                                        </span>
                                    ) : null}
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                                        <Field
                                            id={`${uid}-username`}
                                            label={trans("Username")}
                                            error={form.errors.username}
                                        >
                                            <input
                                                id={`${uid}-username`}
                                                value={form.data.username}
                                                onChange={(e) =>
                                                    form.setData(
                                                        "username",
                                                        e.target.value,
                                                    )
                                                }
                                                maxLength={255}
                                                spellCheck={false}
                                                autoComplete="off"
                                                placeholder={trans("Optional")}
                                                className={`${fieldClass} font-ui-mono text-[12px]/4`}
                                                {...noAutofill}
                                            />
                                        </Field>
                                        <SecretField
                                            id={`${uid}-password`}
                                            label={trans("Password")}
                                            saved={login?.password ?? false}
                                            cleared={form.data.clear_password}
                                            value={form.data.password}
                                            error={form.errors.password}
                                            onChange={(value) =>
                                                form.setData("password", value)
                                            }
                                            onClear={(cleared) =>
                                                form.setData((data) => ({
                                                    ...data,
                                                    password: "",
                                                    clear_password: cleared,
                                                }))
                                            }
                                        />
                                    </div>
                                    <span className="text-[12px]/4 text-fg-muted">
                                        {trans(
                                            "The password is kept encrypted and never shown again.",
                                        )}
                                    </span>
                                </div>
                            </>
                        ) : null}

                        <Field
                            id={`${uid}-url`}
                            label={trans("Address")}
                            hint={
                                signIn === "server"
                                    ? trans(
                                          "Optional. A link, like its dashboard. Only shown here, ServerOS doesn’t connect to it.",
                                      )
                                    : trans(
                                          "Optional. A URL or a host, like db.example.com:5432. Only shown here, ServerOS doesn’t connect to it.",
                                      )
                            }
                            error={form.errors.url}
                        >
                            <input
                                id={`${uid}-url`}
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

                        {signIn === "keys" ? (
                            <div className="flex flex-col gap-1.5">
                                <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                                    <Field
                                        id={`${uid}-access-key`}
                                        label={trans("Access key")}
                                        error={form.errors.access_key}
                                    >
                                        <input
                                            id={`${uid}-access-key`}
                                            value={form.data.access_key}
                                            onChange={(e) =>
                                                form.setData(
                                                    "access_key",
                                                    e.target.value,
                                                )
                                            }
                                            maxLength={255}
                                            spellCheck={false}
                                            autoComplete="off"
                                            placeholder={trans("Optional")}
                                            className={`${fieldClass} font-ui-mono text-[12px]/4`}
                                            {...noAutofill}
                                        />
                                    </Field>
                                    <SecretField
                                        id={`${uid}-secret-key`}
                                        label={trans("Secret key")}
                                        saved={login?.secretKey ?? false}
                                        cleared={form.data.clear_secret_key}
                                        value={form.data.secret_key}
                                        error={form.errors.secret_key}
                                        onChange={(value) =>
                                            form.setData("secret_key", value)
                                        }
                                        onClear={(cleared) =>
                                            form.setData((data) => ({
                                                ...data,
                                                secret_key: "",
                                                clear_secret_key: cleared,
                                            }))
                                        }
                                    />
                                </div>
                                <span className="text-[12px]/4 text-fg-muted">
                                    {trans(
                                        "The secret key is kept encrypted and never shown again.",
                                    )}
                                </span>
                            </div>
                        ) : null}

                        <Field
                            id={`${uid}-notes`}
                            label={trans("Notes")}
                            error={form.errors.notes}
                        >
                            <textarea
                                id={`${uid}-notes`}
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

                        {dropsLogin ? (
                            <p className="text-[12px]/4 text-(--ds-amber)">
                                {trans(
                                    "This kind doesn’t use the saved sign-in details. Saving removes them.",
                                )}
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
