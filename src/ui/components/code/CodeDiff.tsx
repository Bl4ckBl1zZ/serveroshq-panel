/** resources/js/components/code/CodeDiff.vue */
import type { ReactNode } from 'react';
import type { DiffLine } from '@/ui/components/code/yaml';
import { cn } from '@/ui/lib/utils';

export default function CodeDiff({ file, lines, additions, deletions, children }: { file: string; lines: DiffLine[]; additions?: number; deletions?: number; children?: ReactNode }) {
    const added = additions ?? lines.filter((line) => line.sign === '+').length;
    const removed = deletions ?? lines.filter((line) => line.sign === '-').length;

    return (
        <div className="overflow-hidden rounded-lg border-[0.5px] border-edge-row bg-surface-field font-ui-mono shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)]">
            <div className="flex items-center gap-2 border-b-[0.5px] border-edge-tabs px-3 py-[7px] text-[11px]/4">
                <span className="min-w-0 truncate text-fg-secondary">{file}</span>
                <span className="grow" />
                {added ? <span className="text-status-live">+{added}</span> : null}
                {removed ? <span className="text-status-down">−{removed}</span> : null}
            </div>
            {lines.length ? (
                <div className="overflow-x-auto py-1.5">
                    <div className="flex min-w-max flex-col">
                        {lines.map((line, index) => (
                            <div
                                key={index}
                                className={cn(
                                    'flex h-5 items-center pr-3',
                                    line.sign === '-' && 'bg-[rgb(240_105_90/0.09)]',
                                    line.sign === '+' && 'bg-[rgb(62_196_109/0.09)]',
                                    line.sign === '@' && 'mt-1 first:mt-0',
                                )}
                            >
                                <span className="flex w-9 shrink-0 justify-end pr-2.5 text-[11px]/4 text-fg-faint select-none" aria-hidden="true">
                                    {line.no ?? ''}
                                </span>
                                <span className={cn('flex w-4 shrink-0 justify-center text-[12px]/4 select-none', line.sign === '+' ? 'text-status-live' : line.sign === '-' ? 'text-status-down' : 'text-fg-faint')}>
                                    {line.sign === '-' ? '−' : line.sign === '@' ? '' : line.sign}
                                </span>
                                <span className={cn('text-[12px]/4 whitespace-pre', line.sign === '@' ? 'text-fg-faint' : line.sign === ' ' ? 'text-fg-tertiary' : 'text-fg-primary')}>{line.text}</span>
                            </div>
                        ))}
                    </div>
                </div>
            ) : null}
            {children}
        </div>
    );
}
