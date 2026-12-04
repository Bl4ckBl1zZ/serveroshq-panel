/** resources/js/components/code/FileTree.vue */
import { Fragment } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

type Folder = { name: string; files: string[]; flagged: boolean };

export default function FileTree({
    paths,
    selected,
    flagged = [],
    open,
    onOpenChange,
    onSelect,
    className,
}: {
    paths: string[];
    selected: string | null;
    flagged?: string[];
    open: string[];
    onOpenChange: (open: string[]) => void;
    onSelect?: (path: string) => void;
    className?: string;
}) {
    const byName = new Map<string, Folder>();
    for (const path of paths) {
        const slash = path.indexOf('/');

        if (slash === -1) continue;

        const name = path.slice(0, slash);
        const folder = byName.get(name) ?? { name, files: [], flagged: false };

        folder.files.push(path);
        folder.flagged ||= flagged.includes(path);
        byName.set(name, folder);
    }
    const folders = [...byName.values()];

    const rootFiles = paths.filter((path) => !path.includes('/'));

    function toggle(name: string): void {
        onOpenChange(open.includes(name) ? open.filter((entry) => entry !== name) : [...open, name]);
    }

    function fileName(path: string): string {
        return path.slice(path.lastIndexOf('/') + 1);
    }

    return (
        <div className={cn('flex flex-col gap-0.5 p-2', className)} role="tree">
            {folders.map((folder) => (
                <Fragment key={folder.name}>
                    <button
                        type="button"
                        role="treeitem"
                        aria-expanded={open.includes(folder.name)}
                        className="flex h-7.5 w-full shrink-0 items-center gap-1.5 rounded-md pr-2.5 pl-2 text-left transition-colors duration-150 hover:bg-surface-hover"
                        onClick={() => toggle(folder.name)}
                    >
                        <span className={cn('inline-flex text-fg-secondary transition-transform duration-150', open.includes(folder.name) && 'rotate-90')}>
                            <FilledIcon name="chevron-right" />
                        </span>
                        <FilledIcon name="folder-fill" className="text-fg-muted" />
                        <span className="truncate text-[13px]/5 text-fg-secondary">{folder.name}</span>
                        <span className="grow" />
                        {folder.flagged ? <span className="size-1.5 shrink-0 rounded-full bg-[#f5a833]" title={trans('Needs a look')} /> : null}
                        <span className="text-[12px]/4 text-fg-faint">{folder.files.length}</span>
                    </button>
                    {open.includes(folder.name)
                        ? folder.files.map((path) => (
                              <button
                                  key={path}
                                  type="button"
                                  role="treeitem"
                                  aria-selected={selected === path}
                                  className={cn('flex h-7.5 w-full shrink-0 items-center gap-1.5 rounded-md pr-2.5 pl-[52px] text-left transition-colors duration-150', selected === path ? 'bg-edge-row' : 'hover:bg-surface-hover')}
                                  onClick={() => onSelect?.(path)}
                              >
                                  <FilledIcon name="file-fill" className={selected === path ? 'text-fg-primary' : 'text-fg-muted'} />
                                  <span className={cn('truncate text-[13px]/5', selected === path ? 'text-fg-primary' : 'text-fg-secondary')}>{fileName(path)}</span>
                              </button>
                          ))
                        : null}
                </Fragment>
            ))}
            {rootFiles.map((path) => (
                <button
                    key={path}
                    type="button"
                    role="treeitem"
                    aria-selected={selected === path}
                    className={cn('flex h-7.5 w-full shrink-0 items-center gap-1.5 rounded-md pr-2.5 pl-[30px] text-left transition-colors duration-150', selected === path ? 'bg-edge-row' : 'hover:bg-surface-hover')}
                    onClick={() => onSelect?.(path)}
                >
                    <FilledIcon name="file-fill" className={selected === path ? 'text-fg-primary' : 'text-fg-muted'} />
                    <span className={cn('truncate text-[13px]/5', selected === path ? 'text-fg-primary' : 'text-fg-secondary')}>{path}</span>
                </button>
            ))}
        </div>
    );
}
