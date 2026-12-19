import DashButton from '@/ui/components/dash/DashButton';
import { trans } from '@/ui/lib/i18n';
import { useForm, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import openBaoAddressRoutes from '@/ui/routes/workspace/integrations/openbao-address';
import type { Workspace } from '@/ui/types';

const field = 'min-w-0 flex-1 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 py-1 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';

export default function OpenBaoAddress({ integrationId }: { integrationId: number }) {
    const page = usePage<{ workspace: Workspace }>();
    const form = useForm({ url: '', secret: '' });

    function save() {
        const route = openBaoAddressRoutes.update({ workspace: page.props.workspace.slug, integration: integrationId });
        form.put(onWorkspace(route).url, { preserveScroll: true, onFinish: () => form.reset('secret') });
    }

    return (
        <form className="mt-1.5 flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <div className="flex flex-wrap gap-1.5">
                <input value={form.data.url} onChange={(e) => form.setData('url', e.target.value)} spellCheck={false} aria-label={trans('OpenBao address')} placeholder="https://bao.example.com:8200" className={field} required />
                <input value={form.data.secret} onChange={(e) => form.setData('secret', e.target.value)} type="password" autoComplete="off" aria-label={trans('AppRole secret ID or token')} placeholder={trans('Paste the secret ID or token')} className={field} required />
                <DashButton type="submit" size="sm" label={trans('Check and save')} loading={form.processing} />
            </div>
            {form.errors.url || form.errors.secret ? <span className="text-[12px]/4 text-status-down" role="alert">{form.errors.url ?? form.errors.secret}</span> : null}
        </form>
    );
}
