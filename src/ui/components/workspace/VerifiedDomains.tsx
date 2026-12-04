/** resources/js/components/workspace/VerifiedDomains.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { router, useForm, usePage } from '@/ui/lib/inertia';
import { SolarCopy as Copy, SolarRotateCw as RotateCw } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import emailDomainsRoutes from '@/ui/routes/workspace/settings/email-domains';

export type EmailDomain = {
    id: number;
    domain: string;
    verified: boolean;
    verifiedAt: string | null;
    checkedAt: string | null;
    record: { name: string; value: string };
};

export type EmailDomains = {
    available: boolean;
    domains: EmailDomain[];
};

const pill = {
    verified: 'bg-(--ds-green-bg) text-(--ds-green)',
    waiting: 'bg-(--ds-amber-bg) text-(--ds-amber)',
};
const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function VerifiedDomains({ emailDomains }: { emailDomains: EmailDomains }) {
    const page = usePage<{ workspace: { slug: string } }>();

    const domainForm = useForm({ domain: '' });
    function addDomain(e: FormEvent): void {
        e.preventDefault();
        domainForm.post(onWorkspace(emailDomainsRoutes.store(page.props.workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: () => domainForm.reset(),
        });
    }

    const [checking, setChecking] = useState<number | null>(null);
    function checkDomain(domain: EmailDomain): void {
        setChecking(domain.id);
        router.post(
            onWorkspace(emailDomainsRoutes.check({ workspace: page.props.workspace.slug, emailDomain: domain.id })).url,
            {},
            {
                preserveScroll: true,
                onFinish: () => setChecking(null),
            },
        );
    }

    function removeDomain(domain: EmailDomain): void {
        if (!window.confirm(trans('Remove :domain? Google sign-in, SSO and SCIM stop going by it.', { domain: domain.domain }))) return;
        router.delete(onWorkspace(emailDomainsRoutes.destroy({ workspace: page.props.workspace.slug, emailDomain: domain.id })).url, {
            preserveScroll: true,
            onError: (errors) => {
                if (errors.domain) toast.error(errors.domain);
            },
        });
    }

    const [copied, setCopied] = useState<string | null>(null);
    async function copy(text: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(text);
            setTimeout(() => setCopied(null), 1500);
        } catch {
            toast.error(trans('Couldn’t copy; select it and copy by hand.'));
        }
    }

    return (
        <Tile
            id="verified-domains"
            className="scroll-mt-6"
            icon="globe-fill"
            title={trans('Verified domains')}
            description={trans('Prove your company’s email domain is yours. Google sign-in, single sign-on and SCIM only work for emails on a verified domain.')}
            padded={false}
        >
            <div className="flex flex-col">
                {emailDomains.domains.length ? (
                    <ul className="ds-tile-rows flex flex-col">
                        {emailDomains.domains.map((domain) => (
                            <li key={domain.id} className="ds-tile-row flex flex-col gap-3 px-5 py-3">
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                    <span className="font-ui-mono text-[13px]/5 text-(--ds-text)">{domain.domain}</span>
                                    <span className={cn('rounded-full px-2 py-px text-[11.5px]/4 font-medium', domain.verified ? pill.verified : pill.waiting)}>
                                        {domain.verified ? trans('Verified') : trans('Waiting for DNS')}
                                    </span>
                                    <div className="ml-auto flex gap-1.5">
                                        {!domain.verified ? (
                                            <AppButton size="xs" disabled={checking === domain.id} onClick={() => checkDomain(domain)}>
                                                <RotateCw className={cn('size-3', checking === domain.id && 'animate-spin')} strokeWidth={1.75} />
                                                {trans('Check')}
                                            </AppButton>
                                        ) : null}
                                        <AppButton size="xs" variant="quiet" onClick={() => removeDomain(domain)}>
                                            {trans('Remove')}
                                        </AppButton>
                                    </div>
                                </div>

                                {!domain.verified ? (
                                    <div className="rounded-lg border border-(--ds-border) bg-(--ds-field)">
                                        <p className="px-3.5 pt-3 pb-2 text-[12.5px]/5 text-(--ds-text-muted)">
                                            {trans('Add this TXT record where the domain’s DNS is managed, then press Check. It can go on the domain itself too.')}
                                        </p>
                                        <table className="w-full text-[12px]/5">
                                            <tbody>
                                                <tr className="border-t border-(--ds-divider)">
                                                    <td className="w-16 px-3.5 py-2 font-ui-mono text-(--ds-text-muted)">TXT</td>
                                                    {[domain.record.name, domain.record.value].map((part) => {
                                                        const Icon = copied === part ? Check : Copy;
                                                        return (
                                                            <td key={part} className="px-3.5 py-2">
                                                                <button
                                                                    type="button"
                                                                    className={cn(
                                                                        'flex cursor-pointer items-center gap-1.5 text-left font-ui-mono break-all hover:text-(--ds-text)',
                                                                        focusRing,
                                                                    )}
                                                                    title={trans('Copy')}
                                                                    onClick={() => void copy(part)}
                                                                >
                                                                    {part}
                                                                    <Icon className="size-3 shrink-0 text-(--ds-text-faint)" strokeWidth={1.75} />
                                                                </button>
                                                            </td>
                                                        );
                                                    })}
                                                </tr>
                                            </tbody>
                                        </table>
                                    </div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                ) : null}

                <form className={cn('flex flex-col gap-2 px-5 py-3.5', emailDomains.domains.length && 'border-t border-(--ds-divider)')} onSubmit={addDomain}>
                    <div className="flex flex-wrap items-center gap-2">
                        <Input
                            value={domainForm.data.domain}
                            onChange={(e) => domainForm.setData('domain', e.target.value)}
                            className="h-8 min-w-48 grow basis-56 text-[13px]"
                            placeholder={trans('acme.com')}
                            aria-label={trans('Your company’s email domain')}
                            autoComplete="off"
                            spellCheck="false"
                        />
                        <AppButton size="sm" type="submit" disabled={domainForm.processing || !domainForm.data.domain.trim()}>
                            {trans('Add domain')}
                        </AppButton>
                    </div>
                    <InputError message={domainForm.errors.domain} />
                </form>
            </div>
        </Tile>
    );
}
