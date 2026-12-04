/** resources/js/components/machines/access/GiveAccessDialog.vue */
import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import DashAvatar from '@/ui/components/dash/DashAvatar';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { useForm } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import accessRoutes from '@/ui/routes/workspace/machines/access';
import { initials } from './access';
import type { AccessMember } from './access';

type Props = {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    workspaceSlug: string;
    workspaceName: string;
    machineId: number;
    machineName: string;
    login: string;
    members: AccessMember[];
    expiryDays: number[];
    onDone?: () => void;
};

type Chosen = { kind: 'member'; member: AccessMember; key: string } | { kind: 'external'; email: string; key: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const label = (item: Chosen): string => (item.kind === 'member' ? item.member.name : item.email);

export default function GiveAccessDialog({ open = false, onOpenChange, workspaceSlug, workspaceName, machineId, machineName, login, members, expiryDays, onDone }: Props) {
    const [query, setQuery] = useState('');
    const [chosen, setChosen] = useState<Chosen[]>([]);
    const [days, setDays] = useState<number>(30);
    const [focused, setFocused] = useState(false);
    const [highlighted, setHighlighted] = useState(0);
    const input = useRef<HTMLInputElement | null>(null);

    const form = useForm<{
        people: { userId?: number; email?: string; key: string }[];
        login: string;
        expiresInDays: number | null;
    }>({ people: [], login, expiresInDays: null });

    useWatch(open, (value) => {
        if (!value) return;
        setQuery('');
        setChosen([]);
        setDays(expiryDays.includes(30) ? 30 : (expiryDays[0] ?? 30));
        form.clearErrors();
        requestAnimationFrame(() => input.current?.focus());
    });

    const pickedIds = new Set(chosen.flatMap((item) => (item.kind === 'member' ? [item.member.id] : [])));

    const needle = query.trim().toLowerCase();
    const suggestions = members
        .filter((member) => !pickedIds.has(member.id))
        .filter((member) => !needle || member.name.toLowerCase().includes(needle) || member.email.toLowerCase().includes(needle))
        .slice(0, 5);

    const typedEmail = (() => {
        const value = query.trim().toLowerCase();
        if (!EMAIL.test(value)) return null;
        if (members.some((member) => member.email.toLowerCase() === value)) return null;
        if (chosen.some((item) => item.kind === 'external' && item.email === value)) return null;

        return value;
    })();

    const externals = chosen.filter((item): item is Extract<Chosen, { kind: 'external' }> => item.kind === 'external');

    const showSuggestions = focused || query.trim() !== '';

    useWatch(suggestions.map((member) => member.id).join(','), () => setHighlighted(0));

    function pick(member: AccessMember): void {
        setChosen((list) => [...list, { kind: 'member', member, key: '' }]);
        setQuery('');
        input.current?.focus();
    }

    function addExternal(email: string): void {
        setChosen((list) => [...list, { kind: 'external', email, key: '' }]);
        setQuery('');
        input.current?.focus();
    }

    function drop(index: number): void {
        setChosen((list) => list.filter((_, i) => i !== index));
        form.clearErrors();
    }

    function setKey(index: number, key: string): void {
        setChosen((list) => list.map((item, i) => (i === index ? { ...item, key } : item)));
    }

    function onEnter(): void {
        const member = suggestions[highlighted];
        if (query.trim() !== '' && member) {
            pick(member);
        } else if (typedEmail) {
            addExternal(typedEmail);
        }
    }

    function onBackspace(): void {
        if (query === '' && chosen.length) setChosen((list) => list.slice(0, -1));
    }

    function move(step: number): void {
        const count = suggestions.length;
        if (count) setHighlighted((highlighted + step + count) % count);
    }

    function onKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
        if (e.key === 'Enter') {
            e.preventDefault();
            onEnter();
        } else if (e.key === 'Backspace') {
            onBackspace();
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            move(1);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            move(-1);
        }
    }

    const dayOptions = expiryDays.map((value) => ({
        value,
        label: value === 1 ? trans('In 1 day') : trans('In :count days', { count: String(value) }),
    }));

    const errors = form.errors as Record<string, string | undefined>;

    const generalError = errors.access ?? errors.people ?? errors.expiresInDays ?? errors.login ?? null;

    function keyError(index: number): string | undefined {
        return errors[`people.${index}.key`] ?? errors[`people.${index}.email`] ?? errors[`people.${index}.userId`];
    }

    function submit(e: FormEvent): void {
        e.preventDefault();
        if (!chosen.length) return;
        form.transform(() => ({
            people: chosen.map((item) => (item.kind === 'member' ? { userId: item.member.id, key: item.key.trim() } : { email: item.email, key: item.key.trim() })),
            login,
            expiresInDays: externals.length ? days : null,
        }));
        form.post(
            onWorkspace(
                accessRoutes.store({
                    workspace: workspaceSlug,
                    machine: machineId,
                }),
            ).url,
            {
                preserveScroll: true,
                only: ['access'],
                onSuccess: () => {
                    onOpenChange?.(false);
                    onDone?.();
                },
            },
        );
    }

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[540px]" showCloseButton={false}>
                <form className="flex flex-col" onSubmit={submit}>
                    <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">
                                {trans('Give access to :name', {
                                    name: machineName,
                                })}
                            </DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                {trans('Pick people from :workspace, or add anyone by email.', {
                                    workspace: workspaceName,
                                })}
                            </DialogDescription>
                        </div>
                        <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                    </div>

                    <div className="flex flex-col gap-3.5 px-5 pb-[18px]">
                        <div
                            className={cn(
                                'flex flex-wrap items-center gap-1.5 rounded-[8px] border bg-surface-field py-1.5 pr-2.5 pl-1.5',
                                focused
                                    ? 'border-[rgba(51,97,255,0.7)] shadow-[0_0_0_3px_rgba(51,97,255,0.25),inset_0_1px_2px_rgb(0_0_0/0.4)]'
                                    : 'border-edge-field shadow-field',
                            )}
                            onClick={() => input.current?.focus()}
                        >
                            {chosen.map((item, index) => (
                                <span
                                    key={item.kind === 'member' ? `m${item.member.id}` : `e${item.email}`}
                                    className="flex h-[26px] items-center gap-1.5 rounded-[6px] border-[0.5px] border-edge-strong bg-surface-badge pr-[7px] pl-1"
                                >
                                    {item.kind === 'member' ? (
                                        <DashAvatar src={item.member.avatar} name={item.member.name} size={18} />
                                    ) : (
                                        <span className="flex size-[18px] items-center justify-center rounded-full bg-[rgba(245,168,51,0.18)] text-[10px]/3 font-medium text-[#f5a833]">
                                            {initials(item.email).slice(0, 1)}
                                        </span>
                                    )}
                                    <span className="text-[13px]/5 tracking-[-0.005em] whitespace-nowrap text-fg-primary">{label(item)}</span>
                                    {item.kind === 'external' ? <span className="text-[11px]/[14px] text-[#f5a833]">{trans('External')}</span> : null}
                                    <button
                                        type="button"
                                        className="flex size-3.5 cursor-pointer items-center justify-center rounded-sm text-fg-muted hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                        aria-label={trans('Remove :name', { name: label(item) })}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            drop(index);
                                        }}
                                    >
                                        <X size={10} strokeWidth={1.6} />
                                    </button>
                                </span>
                            ))}
                            <input
                                ref={input}
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                type="text"
                                autoComplete="off"
                                spellCheck={false}
                                aria-label={trans('Name or email')}
                                placeholder={chosen.length ? '' : trans('Name or email')}
                                className="h-[26px] min-w-[120px] flex-1 bg-transparent text-[13px]/5 tracking-[-0.005em] text-fg-primary outline-none placeholder:text-fg-faint"
                                onFocus={() => setFocused(true)}
                                onBlur={() => setFocused(false)}
                                onKeyDown={onKeyDown}
                            />
                        </div>

                        {showSuggestions ? (
                            <div className="flex flex-col gap-0.5 rounded-[9px] border-[0.5px] border-edge-control bg-surface-canvas p-1 shadow-card">
                                {suggestions.length ? (
                                    <>
                                        <span className="pt-1 pb-0.5 pl-2 text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                            {trans('In :workspace', {
                                                workspace: workspaceName,
                                            })}
                                        </span>
                                        {suggestions.map((member, index) => (
                                            <button
                                                key={member.id}
                                                type="button"
                                                className={cn(
                                                    'flex w-full cursor-pointer items-center gap-2.5 rounded-[6px] py-1.5 pr-2.5 pl-2 text-left',
                                                    index === highlighted ? 'bg-[#ececec] dark:bg-[#292929]' : 'hover:bg-surface-hover',
                                                )}
                                                onMouseDown={(e) => e.preventDefault()}
                                                onMouseEnter={() => setHighlighted(index)}
                                                onClick={() => pick(member)}
                                            >
                                                <DashAvatar src={member.avatar} name={member.name} size={22} />
                                                <span className="flex min-w-0 flex-1 flex-col">
                                                    <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{member.name}</span>
                                                    <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">{member.email}</span>
                                                </span>
                                                <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{member.role}</span>
                                            </button>
                                        ))}
                                    </>
                                ) : null}
                                <button
                                    type="button"
                                    className={cn(
                                        'flex w-full items-center gap-2.5 py-[7px] pr-2.5 pl-2 text-left',
                                        suggestions.length ? 'border-t-[0.5px] border-[#e2e2e2] dark:border-[#292929]' : '',
                                        typedEmail ? 'cursor-pointer rounded-[6px] hover:bg-surface-hover' : 'cursor-default',
                                    )}
                                    disabled={!typedEmail}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                        if (typedEmail) addExternal(typedEmail);
                                    }}
                                >
                                    <span className="flex size-[22px] items-center justify-center rounded-full border-[0.5px] border-dashed border-[#c4c4c4] dark:border-[#4d4d4d]">
                                        <FilledIcon name="plus-fill" size={11} className="text-fg-muted" />
                                    </span>
                                    <span className={cn('flex-1 text-[12px]/4 tracking-[-0.005em]', typedEmail ? 'text-fg-primary' : 'text-fg-muted')}>
                                        {typedEmail
                                            ? trans('Add :email as external', {
                                                  email: typedEmail,
                                              })
                                            : trans('Not in :workspace? Type their email to add them as external.', { workspace: workspaceName })}
                                    </span>
                                </button>
                            </div>
                        ) : null}

                        {chosen.length ? (
                            <div className="flex flex-col rounded-[10px] border-[0.5px] border-edge-card bg-surface-card">
                                {chosen.map((item, index) => (
                                    <label
                                        key={item.kind === 'member' ? `k${item.member.id}` : `k${item.email}`}
                                        className={cn('flex flex-col gap-1 border-edge py-[9px] pr-2.5 pl-3.5', index > 0 ? 'border-t-[0.5px]' : '')}
                                    >
                                        <span className="flex items-center gap-3">
                                            <span className="flex min-w-0 flex-1 flex-col">
                                                <span className="truncate text-[13px]/5 text-fg-primary">
                                                    {trans(':name’s key', {
                                                        name: label(item),
                                                    })}
                                                </span>
                                                <span className="text-[12px]/4 text-fg-muted">
                                                    {item.kind === 'member' ? trans('Optional. Leave it empty and they add their own.') : trans('Needed. They can’t add their own.')}
                                                </span>
                                            </span>
                                            <input
                                                value={item.key}
                                                onChange={(e) => setKey(index, e.target.value)}
                                                type="text"
                                                spellCheck={false}
                                                autoComplete="off"
                                                placeholder={trans('ssh-ed25519 AAAA…')}
                                                className="h-[30px] w-[190px] rounded-[7px] border-[0.5px] border-edge-card bg-surface-field px-2.5 font-ui-mono text-[12px]/4 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]"
                                            />
                                        </span>
                                        {keyError(index) ? <span className="text-[12px]/4 text-status-down">{keyError(index)}</span> : null}
                                    </label>
                                ))}
                            </div>
                        ) : null}

                        <div className="flex flex-col rounded-[10px] border-[0.5px] border-edge-card bg-surface-card">
                            <div className="flex items-center gap-3 py-[9px] pr-2.5 pl-3.5">
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="text-[13px]/5 text-fg-primary">{trans('Logs in as')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">
                                        {trans('The login ServerOS looks after on :name', {
                                            name: machineName,
                                        })}
                                    </span>
                                </div>
                                <span className="flex h-[30px] w-[190px] items-center rounded-[7px] border-[0.5px] border-edge-card bg-surface-field pr-[9px] pl-2.5 font-ui-mono text-[12px]/4 text-fg-primary shadow-field">
                                    {login}
                                </span>
                            </div>
                            <div className="flex items-center gap-3 border-t-[0.5px] border-edge py-[9px] pr-2.5 pl-3.5">
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="text-[13px]/5 text-fg-primary">{trans('Access ends')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">
                                        {trans('For people outside :workspace', {
                                            workspace: workspaceName,
                                        })}
                                    </span>
                                </div>
                                <SelectMenu<number>
                                    value={days}
                                    onValueChange={setDays}
                                    options={dayOptions}
                                    disabled={!externals.length}
                                    aria-label={trans('Access ends')}
                                    className="h-[30px] w-[190px] rounded-[7px] border-[0.5px] border-edge-card bg-surface-field pr-[9px] pl-2.5 text-[13px]/5 text-fg-primary shadow-field"
                                />
                            </div>
                        </div>

                        {externals.length ? (
                            <p className="flex items-start gap-2.5 rounded-[8px] border-[0.5px] border-[rgba(245,168,51,0.22)] bg-[rgba(245,168,51,0.07)] px-3 py-2.5 text-[12px]/[18px] tracking-[-0.005em] text-fg-secondary">
                                <FilledIcon name="info-fill" size={14} className="mt-0.5 text-[#f5a833]" />
                                <span>
                                    {externals.length === 1
                                        ? trans(
                                              ':email isn’t in :workspace. ServerOS adds the key you paste for them and takes it off when their access ends. They don’t get a ServerOS account.',
                                              {
                                                  email: externals[0]!.email,
                                                  workspace: workspaceName,
                                              },
                                          )
                                        : trans(
                                              ':count people aren’t in :workspace. ServerOS adds the keys you paste for them and takes them off when their access ends. They don’t get a ServerOS account.',
                                              {
                                                  count: String(externals.length),
                                                  workspace: workspaceName,
                                              },
                                          )}
                                </span>
                            </p>
                        ) : null}

                        {generalError ? <p className="text-[12px]/4 text-status-down">{generalError}</p> : null}
                    </div>

                    <div className="flex items-center gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <span className="flex-1 text-[13px]/5 text-fg-muted">
                            {chosen.length === 1
                                ? trans('1 person')
                                : trans(':count people', {
                                      count: String(chosen.length),
                                  })}
                        </span>
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                        <DashButton type="submit" variant="primary" label={trans('Give access')} loading={form.processing} disabled={!chosen.length} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
