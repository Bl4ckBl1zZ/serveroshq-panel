/** resources/js/components/deploy/TemplateCatalogue.vue */
import { useState } from 'react';
import type { DragEvent } from 'react';
import ServiceCard from '@/ui/components/dash/ServiceCard';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { ServiceTemplate } from '@/ui/components/workspace/DeployServiceDialog';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { shortDescription } from './catalog';
import TemplateLogo from './TemplateLogo';

export type CatalogueGroup = {
    category: string;
    count: number;
    items: ServiceTemplate[];
    more: boolean;
};

export default function TemplateCatalogue({
    groups,
    picked,
    showUpload,
    query,
    onPick,
    onChoose,
    onSeeAll,
    onDrop: emitDrop,
    onChooseFiles,
}: {
    groups: CatalogueGroup[];
    picked: string | null;
    showUpload: boolean;
    query: string;
    onPick?: (template: ServiceTemplate) => void;
    onChoose?: (template: ServiceTemplate) => void;
    onSeeAll?: (category: string) => void;
    onDrop?: (transfer: DataTransfer | null) => void;
    onChooseFiles?: () => void;
}) {
    const [dragging, setDragging] = useState(false);

    function onDrop(event: DragEvent): void {
        event.preventDefault();
        setDragging(false);
        emitDrop?.(event.dataTransfer);
    }

    return (
        <div className="flex flex-col gap-5 px-5 py-4">
            {showUpload ? (
                <div
                    className={cn(
                        'flex h-14 shrink-0 items-center gap-3 rounded-[8px] border border-dashed pr-3 pl-2.5 transition-colors duration-150',
                        dragging
                            ? 'border-[rgb(77_123_255/0.9)] bg-[rgb(51_97_255/0.06)]'
                            : 'border-[#d4d4d4] bg-[#fafafa] dark:border-[#383838] dark:bg-[#1a1a1a]',
                    )}
                    onDragOver={(event) => {
                        event.preventDefault();
                        setDragging(true);
                    }}
                    onDragLeave={(event) => {
                        event.preventDefault();
                        setDragging(false);
                    }}
                    onDrop={onDrop}
                >
                    <span
                        className="flex size-8 shrink-0 items-center justify-center rounded-[6px] bg-linear-to-b from-white to-[#f2f2f2] text-[#555] shadow-[0_1px_2px_rgb(0_0_0/0.1),0_0_0_0.5px_rgb(0_0_0/0.1)] dark:from-[#2e2e2e] dark:to-[#232323] dark:text-[#d0d0d0] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.07),0_3px_6px_-2px_rgb(0_0_0/0.35),0_1px_1.5px_rgb(0_0_0/0.55)]"
                        aria-hidden="true"
                    >
                        <FilledIcon name="upload-fill" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-px">
                        <span className="truncate text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{trans('Your own code')}</span>
                        <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                            {trans('Paste a repository link in search, or drop a folder or a .zip here.')}
                        </span>
                    </span>
                    <button type="button" className="dash-button dash-button--secondary h-6! shrink-0" onClick={() => onChooseFiles?.()}>
                        {trans('Choose files')}
                    </button>
                </div>
            ) : null}

            {groups.length === 0 ? <p className="px-3 py-16 text-center text-[13px]/5 text-fg-muted">{trans('Nothing matches “:query”.', { query })}</p> : null}

            {groups.map((group) => (
                <section key={group.category} className="flex flex-col gap-2" aria-label={trans(group.category)}>
                    <div className="flex items-center gap-2">
                        <h3 className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans(group.category)}</h3>
                        <span className="font-ui-mono text-[12px]/4 text-fg-faint">{group.count}</span>
                        <span className="flex-1" />
                        {group.more ? (
                            <button
                                type="button"
                                className="flex cursor-pointer items-center gap-[3px] rounded-[4px] text-[12px]/4 font-medium tracking-[-0.005em] text-fg-muted hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                onClick={() => onSeeAll?.(group.category)}
                            >
                                {trans('See all')}
                                <FilledIcon name="chevron-right" size={12} />
                            </button>
                        ) : null}
                    </div>
                    <div className="grid grid-cols-1 gap-2 min-[560px]:grid-cols-2 sm:grid-cols-3" role="radiogroup" aria-label={trans(group.category)}>
                        {group.items.map((template) => (
                            <ServiceCard
                                key={template.slug}
                                id={`template-${template.slug}`}
                                name={template.name}
                                description={shortDescription(template.description)}
                                title={template.description}
                                selected={picked === template.slug}
                                onClick={() => onPick?.(template)}
                                onDoubleClick={() => onChoose?.(template)}
                                logoSlot={<TemplateLogo icon={template.icon} />}
                            />
                        ))}
                    </div>
                </section>
            ))}
        </div>
    );
}
