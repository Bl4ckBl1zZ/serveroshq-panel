/** resources/js/components/home/HomeEmpty.vue */
import { Plug, Plus } from 'lucide-react';
import type { ComponentType } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import { packageModules } from '@/ui/extensions';
import { trans } from '@/ui/lib/i18n';

// What a package adds under the buttons of a workspace with no machines yet.
const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/workspace/Home/empty');

export default function HomeEmpty({ canManage, onConnect, onCreate }: { canManage: boolean; onConnect?: () => void; onCreate?: () => void }) {
    return (
        <section className="flex flex-col items-center" aria-labelledby="home-empty-title">
            <EmptyArt kind="art" className="h-auto max-w-full!" />
            <div className="flex max-w-[372px] flex-col items-center gap-1 pt-1">
                <h1 id="home-empty-title" className="text-center text-[16px]/6 font-medium tracking-[-0.015em] text-fg-primary">
                    {trans('Welcome to ServerOS')}
                </h1>
                <p className="text-center text-[13px]/5 font-medium tracking-[-0.005em] text-pretty text-fg-muted">
                    {trans('Start with a project: an app and what it uses, like its database and cache. Then connect the machine it runs on.')}
                </p>
                {canManage ? (
                    <div className="flex flex-wrap justify-center gap-2 pt-4">
                        <DashButton icon={Plug} label={trans('Connect a machine')} aria-haspopup="dialog" onClick={() => onConnect?.()} />
                        <DashButton variant="primary" icon={Plus} label={trans('New project')} aria-haspopup="dialog" onClick={() => onCreate?.()} />
                    </div>
                ) : null}
            </div>
            <ExtensionSlot name="workspace/Home/empty" parts={slotParts} />
        </section>
    );
}
