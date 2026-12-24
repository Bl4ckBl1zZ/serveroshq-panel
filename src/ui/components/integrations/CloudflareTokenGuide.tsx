import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';

// Only documented keys prefill a user token. Load balancers have to be added by hand.
// https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/
const base = [
    { label: 'Zone › Zone › Read', key: 'zone', type: 'read' },
    { label: 'Zone › DNS › Edit', key: 'dns', type: 'edit' },
    { label: 'Zone › Cache Purge › Purge', key: 'cache', type: 'purge' },
];
const query = 'permissionGroupKeys=' + encodeURIComponent(JSON.stringify(base.map(({ key, type }) => ({ key, type })))) + '&accountId=%2A&zoneId=all&name=ServerOS';

export function cloudflareGuide(loadBalancers: boolean) {
    const byHand = loadBalancers ? ['Account › Load Balancing: Monitors and Pools › Edit', 'Zone › Load Balancers › Edit'] : [];
    const permissions = [...base.map(({ label }) => label), ...byHand];
    // In the order the person acts: the permissions the link can't fill in are added by hand (an
    // account permission is what makes the account scope show up), then the scope is narrowed
    // (Cloudflare's docs call that part of the form Policies), then the token is created.
    const hint = [
        trans('Cloudflare opens with the permissions filled in.'),
        ...(byHand.length ? [trans('The link can’t fill in :permissions. Add them by hand in Cloudflare.', { permissions: byHand.join(', ') })] : []),
        loadBalancers
            ? trans('The token is set to all accounts and all zones. Under Policies, set the scope to the account, and to only the zones ServerOS may change.')
            : trans('The token is set to all zones. Under Policies, set the scope to only the zones ServerOS may change.'),
        trans('Then create the token. Or copy a prompt for your own AI agent.'),
        // Chinese and Japanese sentences end in a full-width mark that already leaves room, so no space follows it.
    ].reduce((text, sentence) => text + (/[。！？]$/.test(text) ? '' : ' ') + sentence);
    const prompt = [
        trans('Make me a Cloudflare API token for ServerOS, a server control panel. Use my Cloudflare dashboard or API access.'),
        '',
        trans('It has to be a user API token (My Profile › API Tokens), named “:name”, with exactly these permissions:', { name: 'ServerOS' }),
        ...permissions.map((permission) => '- ' + permission),
        '',
        loadBalancers
            ? trans('Limit it to the zones ServerOS may change, and to the account they are in. Ask me which zones and which account if you don’t know.')
            : trans('Limit it to the zones ServerOS may change. Ask me which zones if you don’t know.'),
        '',
        trans('Before you create anything, show me the plan and wait for my OK.'),
        trans('Show the token only to me, so I can paste it into ServerOS. Don’t share it anywhere else.'),
        trans('Don’t ask me to paste an existing key or token into this chat.'),
        '',
    ].join('\n');

    return { permissions, byHand, hint, prompt };
}

export default function CloudflareTokenGuide({ link, linkLabel }: { link: string; linkLabel: string | null }) {
    const [loadBalancers, setLoadBalancers] = useState(false);
    const [showPrompt, setShowPrompt] = useState(false);
    const { permissions, hint, prompt } = cloudflareGuide(loadBalancers);

    async function copyPrompt(): Promise<void> {
        try {
            await navigator.clipboard.writeText(prompt);
            toast.success(trans('Copied the prompt. Paste it into your agent.'));
        } catch {
            setShowPrompt(true);
            toast.error(trans('Couldn’t copy. Select it and copy it yourself.'));
        }
    }

    return (
        <div className="flex flex-col gap-2.5 rounded-[10px] border-[0.5px] border-edge-card bg-surface-card px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-2">
                <DashButton href={link + '?' + query} external icon="open-fill" label={trans('Create token in Cloudflare')} />
                <DashButton icon="copy" label={trans('Copy prompt')} onClick={() => void copyPrompt()} />
            </div>
            {showPrompt ? (
                <pre className="max-h-[200px] overflow-auto rounded-[8px] border-[0.5px] border-edge-field bg-surface-field px-3 py-2.5 font-ui-mono text-[11.5px]/[17px] break-words whitespace-pre-wrap text-fg-secondary select-all">{prompt}</pre>
            ) : null}
            <p aria-live="polite" className="text-[12px]/4 text-fg-muted">{hint}</p>
            <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <legend className="sr-only">{trans('Extra permissions')}</legend>
                <span className="text-[12px]/4 text-fg-tertiary">{trans('Also add')}</span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px]/5 text-fg-secondary">
                    <input type="checkbox" checked={loadBalancers} onChange={(e) => setLoadBalancers(e.target.checked)} className="accent-(--ds-blue)" />
                    {trans('Load balancers')}
                </label>
            </fieldset>
            <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[12px]/4 text-fg-tertiary hover:text-fg-primary [&::-webkit-details-marker]:hidden">
                    <FilledIcon name="chevron-right" size={12} className="transition-transform group-open:rotate-90" />
                    {trans('Add the permissions by hand')}
                </summary>
                <div className="flex flex-col gap-2 pt-2 pl-[18px]">
                    <p className="text-[12px]/4 text-fg-muted">
                        {loadBalancers
                            ? trans('Create a custom token with these permissions, for the zones ServerOS may change and the account they are in.')
                            : trans('Create a custom token with these permissions, for the zones ServerOS may change.')}
                    </p>
                    <ul className="flex flex-col gap-0.5 font-ui-mono text-[11.5px]/[17px] text-fg-secondary">
                        {permissions.map((permission) => <li key={permission}>{permission}</li>)}
                    </ul>
                    <a href={link} target="_blank" rel="noopener" className="inline-flex w-fit items-center gap-1 text-[12px]/4 text-fg-muted hover:text-fg-primary">
                        {linkLabel ?? link}<FilledIcon name="open-fill" size={12} />
                    </a>
                </div>
            </details>
        </div>
    );
}
