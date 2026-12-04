/** resources/js/components/home/NewProjectDialog.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import projects from '@/ui/routes/workspace/projects';

export default function NewProjectDialog({ open = false, onOpenChange }: { open?: boolean; onOpenChange?: (value: boolean) => void }) {
    const page = usePage<{ workspace: { slug: string } }>();
    const [name, setName] = useState('');
    const [saving, setSaving] = useState(false);

    useWatch(open, (value) => {
        if (value) setName('');
    });

    function create(): void {
        if (!name.trim() || saving) return;
        setSaving(true);
        router.post(
            onWorkspace(projects.store(page.props.workspace.slug)).url,
            { name: name.trim() },
            {
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t create it.')),
                onFinish: () => setSaving(false),
            },
        );
    }

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-fg-primary sm:max-w-md">
                <form
                    className="flex flex-col gap-4 p-5"
                    onSubmit={(e) => {
                        e.preventDefault();
                        create();
                    }}
                >
                    <div className="flex flex-col gap-1">
                        <DialogTitle className="text-[15px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('New project')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans('Name it after the app, like Shop or Shop staging. You add what’s in it next.')}
                        </DialogDescription>
                    </div>
                    <label className="dash-field">
                        <span className="sr-only">{trans('Project name')}</span>
                        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoFocus placeholder={trans('Shop')} />
                    </label>
                    <div className="flex justify-end gap-2">
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                        <DashButton variant="primary" type="submit" label={trans('Create project')} loading={saving} disabled={!name.trim()} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
