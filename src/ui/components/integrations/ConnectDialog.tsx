/** resources/js/components/integrations/ConnectDialog.vue */
import { Fragment } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import CloudflareTokenGuide from '@/ui/components/integrations/CloudflareTokenGuide';
import IntegrationLogo from '@/ui/components/integrations/IntegrationLogo';
import type { ConnectField, ProviderInfo } from '@/ui/components/integrations/integrations';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { useForm, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import integrationRoutes from '@/ui/routes/workspace/integrations';
import type { Workspace } from '@/ui/types';

type Props = {
    provider: ProviderInfo | null;
    logo?: string | null;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';

export default function ConnectDialog({ provider, logo = null, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: Workspace }>();

    const form = useForm<{ label: string; credentials: Record<string, string>; from: string }>({
        label: '',
        credentials: {},
        from: '',
    });

    useWatch(open, (shown) => {
        if (!shown) return;
        form.clearErrors();
        form.setData({
            label: '',
            credentials: Object.fromEntries((provider?.fields ?? []).map((field) => [field.key, field.value ?? ''])),
            from: String(provider?.reuse?.accounts[0]?.id ?? ''),
        });
    });

    const errors = form.errors as Record<string, string>;

    const reuseOptions = provider?.reuse
        ? [
              ...provider.reuse.accounts.map((account) => ({
                  value: String(account.id),
                  label: trans('Use the token of :account (:provider)', {
                      account: account.label,
                      provider: provider.reuse?.provider ?? '',
                  }),
              })),
              { value: '', label: trans('Paste a new token') },
          ]
        : [];
    const reusing = form.data.from !== '';
    const shownFields = (provider?.fields ?? []).filter((field) => !(reusing && field.secret));
    const reuseError = reusing
        ? (errors.from ??
          (provider?.fields ?? [])
              .filter((field) => field.secret)
              .map((field) => errors[`credentials.${field.key}`])
              .find(Boolean) ??
          null)
        : null;

    function linkOf(field: ConnectField): string | null {
        const chosen = field.options?.find((option) => option.value === form.data.credentials[field.key]);

        return chosen?.link ?? field.link;
    }

    function setCredential(key: string, value: string): void {
        form.setData('credentials', { ...form.data.credentials, [key]: value });
    }

    async function copySnippet(field: ConnectField): Promise<void> {
        try {
            await navigator.clipboard.writeText(field.snippet ?? '');
            toast.success(trans(':name copied', { name: field.snippetLabel ?? '' }));
        } catch {
            toast.error(trans('Could not copy. Select it and copy it manually.'));
        }
    }

    function submit(): void {
        if (!provider) return;
        form.transform((data) => ({
            label: data.label,
            credentials: data.credentials,
            ...(data.from === '' ? {} : { from: data.from }),
        }));
        form.post(onWorkspace(integrationRoutes.connect({ workspace: page.props.workspace.slug, provider: provider.key })).url, {
            preserveScroll: true,
            onSuccess: () => onOpenChange?.(false),
        });
    }

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent
                className="workspace-panel ds-modal max-h-[calc(100svh-2rem)] gap-0 overflow-y-auto !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[480px]"
                showCloseButton={false}
            >
                {provider ? (
                    <form
                        className="flex flex-col"
                        onSubmit={(e) => {
                            e.preventDefault();
                            submit();
                        }}
                    >
                        <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                            <IntegrationLogo logo={logo ?? provider.key} />
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Connect :name', { name: provider.name })}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-fg-tertiary">{trans('ServerOS checks it with :name before saving it.', { name: provider.name })}</DialogDescription>
                            </div>
                            <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                        </div>

                        <div className="flex flex-col gap-4 px-5 pb-[18px]">
                            {reuseOptions.length ? (
                                <label className="flex flex-col gap-1.5">
                                    <span className="text-[12.5px]/4 text-fg-tertiary">{trans('Token')}</span>
                                    <SelectMenu
                                        value={form.data.from}
                                        onValueChange={(value: string) => form.setData('from', value)}
                                        options={reuseOptions}
                                        aria-label={trans('Token')}
                                        className={fieldClass}
                                    />
                                    {reuseError ? (
                                        <span className="text-[12px]/4 text-status-down" role="alert">
                                            {reuseError}
                                        </span>
                                    ) : null}
                                    {reusing ? (
                                        <span className="text-[12px]/4 text-fg-muted">
                                            {trans(
                                                'ServerOS checks the token can do this before saving it. If it can’t, add the permissions in :provider or paste a new token.',
                                                { provider: provider.reuse?.provider ?? '' },
                                            )}
                                        </span>
                                    ) : null}
                                </label>
                            ) : null}
                            {shownFields.map((field, index) => {
                                const link = linkOf(field);
                                const guide = provider.key === 'cloudflare' && field.key === 'token' && link;
                                const error = errors[`credentials.${field.key}`];
                                return (
                                    <Fragment key={field.key}>
                                        {guide ? <CloudflareTokenGuide link={guide} linkLabel={field.linkLabel} /> : null}
                                        <label className="flex flex-col gap-1.5">
                                            <span className="flex items-center justify-between gap-3 text-[12.5px]/4 text-fg-tertiary">
                                                {field.label}
                                                {link && !guide ? (
                                                    <a href={link} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-fg-muted hover:text-fg-primary">
                                                        {field.linkLabel ?? link}
                                                        <FilledIcon name="open-fill" size={12} />
                                                    </a>
                                                ) : null}
                                            </span>
                                            {field.options?.length ? (
                                                <SelectMenu
                                                    value={form.data.credentials[field.key]}
                                                    onValueChange={(value: string) => setCredential(field.key, value)}
                                                    options={field.options}
                                                    aria-label={field.label}
                                                    required={field.required !== false}
                                                    className={fieldClass}
                                                />
                                            ) : (
                                                <input
                                                    value={form.data.credentials[field.key] ?? ''}
                                                    onChange={(e) => setCredential(field.key, e.target.value)}
                                                    type={field.secret ? 'password' : 'text'}
                                                    autoComplete="off"
                                                    spellCheck="false"
                                                    placeholder={field.placeholder ?? ''}
                                                    autoFocus={index === 0}
                                                    className={cn(fieldClass, field.secret ? 'font-ui-mono' : '')}
                                                    aria-invalid={!!error}
                                                    required={field.required !== false}
                                                />
                                            )}
                                            {error ? (
                                                <span className="text-[12px]/4 text-status-down" role="alert">
                                                    {error}
                                                </span>
                                            ) : null}
                                            {field.help ? <span className="text-[12px]/4 text-fg-muted">{field.help}</span> : null}
                                        </label>
                                        {field.snippet ? (
                                            <details className="group -mt-2 rounded-[8px] border-[0.5px] border-edge-field bg-surface-field shadow-field">
                                                <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-[12px]/4 text-fg-tertiary hover:text-fg-primary [&::-webkit-details-marker]:hidden">
                                                    <FilledIcon name="chevron-right" size={12} className="transition-transform group-open:rotate-90" />
                                                    <span className="flex-1">{trans('Show the :name', { name: field.snippetLabel ?? '' })}</span>
                                                    <DashButton
                                                        size="sm"
                                                        label={trans('Copy')}
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            void copySnippet(field);
                                                        }}
                                                    />
                                                </summary>
                                                <pre className="max-h-48 overflow-auto border-t-[0.5px] border-edge-field px-2.5 py-2 font-ui-mono text-[11.5px]/[17px] whitespace-pre text-fg-secondary">{field.snippet}</pre>
                                            </details>
                                        ) : null}
                                    </Fragment>
                                );
                            })}

                            <label className="flex flex-col gap-1.5">
                                <span className="text-[12.5px]/4 text-fg-tertiary">{trans('Name')}</span>
                                <input
                                    value={form.data.label}
                                    onChange={(e) => form.setData('label', e.target.value)}
                                    type="text"
                                    maxLength={80}
                                    placeholder={provider.multiple ? trans('Optional, like the project’s name') : provider.name}
                                    className={fieldClass}
                                />
                                {errors.label ? (
                                    <span className="text-[12px]/4 text-status-down" role="alert">
                                        {errors.label}
                                    </span>
                                ) : null}
                            </label>

                            {provider.capabilities.length && provider.key !== 'cloudflare' ? (
                                <ul className="flex flex-col gap-1.5 rounded-[10px] border-[0.5px] border-edge-card bg-surface-card px-3.5 py-3" aria-label={trans('What it can do')}>
                                    {provider.capabilities.map((capability) => (
                                        <li key={capability.key} className="flex items-start gap-2 text-[12.5px]/[18px]">
                                            <FilledIcon name="check" size={14} className="mt-0.5 text-status-live" />
                                            <span className="text-fg-secondary">{capability.label}</span>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                        </div>

                        <div className="flex items-center gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                            <span className="flex-1 text-[12px]/4 text-fg-muted">{trans('Kept encrypted. It’s never shown again.')}</span>
                            <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                            <DashButton type="submit" variant="primary" label={form.processing ? trans('Checking…') : trans('Connect')} loading={form.processing} />
                        </div>
                    </form>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
