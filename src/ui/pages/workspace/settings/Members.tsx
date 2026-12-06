/** resources/js/pages/workspace/settings/Members.vue */
import { useState } from 'react';
import type { ComponentType, FormEvent } from 'react';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import InputError from '@/ui/components/InputError';
import { Avatar, AvatarFallback, AvatarImage } from '@/ui/components/ui/avatar';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuGroup, SelectMenuOption } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import PickerMenu from '@/ui/components/workspace/PickerMenu';
import type { PickerOption } from '@/ui/components/workspace/PickerMenu';
import ScimProvisioning from '@/ui/components/workspace/ScimProvisioning';
import type { ScimSettings } from '@/ui/components/workspace/ScimProvisioning';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import { getInitials } from '@/ui/composables/useInitials';
import { licenseSettingsPath, useSelfHosted } from '@/ui/composables/useSelfHosted';
import { packageModules } from '@/ui/extensions';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link, router, useForm, usePage } from '@/ui/lib/inertia';
import {
    SolarMail as Mail,
    SolarPencil as Pencil,
    SolarShieldCheck as ShieldCheck,
    SolarTrash2 as Trash2,
    SolarUserPlus as UserPlus,
    SolarUsers as Users,
} from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import invitationRoutes from '@/ui/routes/workspace/invitations';
import joinRequestRoutes from '@/ui/routes/workspace/join-requests';
import memberRoutes from '@/ui/routes/workspace/members';
import roleRoutes from '@/ui/routes/workspace/roles';
import type { Workspace, WorkspaceInvitation, WorkspaceMember, WorkspaceRoleKey, WorkspaceRoleOption } from '@/ui/types';

const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/workspace/settings/Members');

type CustomRole = {
    id: number;
    name: string;
    description: string | null;
    permissions: string[];
};

type JoinRequest = {
    id: number;
    name: string;
    email: string;
    avatar: string | null;
    domain: string | null;
    askedAt: string | null;
};

type Props = {
    workspace: Workspace;
    members: (WorkspaceMember & {
        customRoleId: number | null;
        twoFactor: boolean;
        scim?: boolean;
    })[];
    invitations: (WorkspaceInvitation & { customRoleId: number | null })[];
    roles: WorkspaceRoleOption[];
    canManageMembers: boolean;
    hasStaffRoles: boolean;
    hasCustomRoles: boolean;
    customRoles: CustomRole[];
    permissions: { value: string; label: string }[];
    requireTwoFactor: boolean;
    joinRequests: JoinRequest[];
    joinRole: string;
    scim?: ScimSettings | null;
};

const dateFormat = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
});

function formatDate(value: string | null): string {
    return value ? dateFormat.format(new Date(value)) : '';
}

const selectClass =
    'h-8 rounded-md border border-input bg-transparent pr-2.5 pl-3 text-[13px]/4 text-(--ds-text) shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed dark:bg-input/30';

const proBadge =
    'rounded-[4px] border border-(--ds-blue-border) bg-(--ds-blue-bg)/70 px-1.5 py-0.5 font-body text-[10px]/3 font-medium tracking-[0.08em] text-(--ds-blue-strong) uppercase';

export default function Members(props: Props) {
    const {
        workspace,
        members,
        invitations,
        roles,
        canManageMembers,
        hasStaffRoles,
        hasCustomRoles,
        customRoles,
        permissions,
        requireTwoFactor,
        joinRequests,
        joinRole,
    } = props;
    const page = usePage<{ errors: Record<string, string | undefined> }>();
    const selfHosted = useSelfHosted();

    const slug = workspace.slug;

    const assignableRoles = roles.filter((role) => role.value !== 'owner');

    function roleLabel(role: WorkspaceRoleKey, customRoleId?: number | null): string {
        const custom = customRoles.find((item) => item.id === customRoleId);
        if (custom) return custom.name;
        return roles.find((option) => option.value === role)?.label ?? role;
    }

    function roleValue(role: WorkspaceRoleKey, customRoleId: number | null): string {
        return customRoleId ? `custom:${customRoleId}` : role;
    }

    const [editing, setEditing] = useState<CustomRole | null>(null);
    const roleForm = useForm({
        name: '',
        description: '',
        permissions: [] as string[],
    });
    const [showRoleForm, setShowRoleForm] = useState(false);

    function startRole(role: CustomRole | null): void {
        setEditing(role);
        roleForm.clearErrors();
        roleForm.setData({
            name: role?.name ?? '',
            description: role?.description ?? '',
            permissions: [...(role?.permissions ?? [])],
        });
        setShowRoleForm(true);
    }

    function saveRole(e: FormEvent): void {
        e.preventDefault();
        const options = {
            preserveScroll: true,
            onSuccess: () => {
                setShowRoleForm(false);
            },
        };
        if (editing) {
            const route = roleRoutes.update({ workspace: slug, role: editing.id });
            roleForm.put(onWorkspace(route).url, options);
        } else {
            roleForm.post(onWorkspace(roleRoutes.store(slug)).url, options);
        }
    }

    function deleteRole(role: CustomRole): void {
        if (!window.confirm(trans('Delete the :name role? Its members become Viewers.', { name: String(role.name) }))) return;
        const route = roleRoutes.destroy({ workspace: slug, role: role.id });
        router.delete(onWorkspace(route).url, { preserveScroll: true });
    }

    function permissionLabel(value: string): string {
        return permissions.find((p) => p.value === value)?.label ?? value;
    }

    function isRoleAvailable(role: WorkspaceRoleOption): boolean {
        return !role.staff || hasStaffRoles;
    }

    function canEdit(member: WorkspaceMember): boolean {
        return canManageMembers && member.role !== 'owner' && !member.isYou;
    }

    function customRoleGroup(): SelectMenuGroup<string>[] {
        return hasCustomRoles && customRoles.length
            ? [
                  {
                      label: trans('Your roles'),
                      options: customRoles.map((role) => ({ value: `custom:${role.id}`, label: role.name })),
                  },
              ]
            : [];
    }

    const [inviteRole, setInviteRole] = useState<string>(hasStaffRoles ? 'member' : 'admin');
    const inviteRoleOptions: (SelectMenuOption<string> | SelectMenuGroup<string>)[] = [
        ...assignableRoles.map((role) => ({
            value: role.value as string,
            label: role.label + (isRoleAvailable(role) ? '' : ' (Pro)'),
            disabled: !isRoleAvailable(role),
        })),
        ...customRoleGroup(),
    ];

    function memberRoleOptions(member: WorkspaceMember): (SelectMenuOption<string> | SelectMenuGroup<string>)[] {
        return [
            ...assignableRoles.map((role) => ({
                value: role.value as string,
                label: role.label,
                disabled: !isRoleAvailable(role) && role.value !== member.role,
            })),
            ...customRoleGroup(),
        ];
    }

    function changeRole(member: WorkspaceMember, role: string): void {
        router.patch(onWorkspace(memberRoutes.update({ workspace: slug, member: member.id })).url, { role }, { preserveScroll: true });
    }

    function removeMember(member: WorkspaceMember & { scim?: boolean }): void {
        const message = member.isYou
            ? trans("Leave :name? You'll need a new invite to come back.", { name: String(workspace.name) })
            : member.scim
              ? trans(
                    'Remove :nameValue from :name2? Your identity provider manages them, so its next sync may add them back. To keep them out, remove them there.',
                    { nameValue: String(member.name), name2: String(workspace.name) },
                )
              : trans('Remove :nameValue from :name2?', { nameValue: String(member.name), name2: String(workspace.name) });

        if (!window.confirm(message)) {
            return;
        }

        router.delete(onWorkspace(memberRoutes.destroy({ workspace: slug, member: member.id })).url, { preserveScroll: true });
    }

    function revoke(invitation: WorkspaceInvitation): void {
        router.delete(onWorkspace(invitationRoutes.destroy({ workspace: slug, invitation: invitation.id })).url, { preserveScroll: true });
    }

    const joinRoleOptions: PickerOption<string>[] = [
        ...assignableRoles.filter((role) => isRoleAvailable(role)).map((role) => ({ value: role.value as string, label: role.label })),
        ...(hasCustomRoles ? customRoles.map((role) => ({ value: `custom:${role.id}`, label: role.name })) : []),
    ];
    const [requestRoles, setRequestRoles] = useState<Record<number, string>>({});
    function requestRole(request: JoinRequest): string {
        const fallback = joinRoleOptions.some((option) => option.value === joinRole) ? joinRole : (joinRoleOptions[0]?.value ?? 'admin');
        return requestRoles[request.id] ?? fallback;
    }

    const [deciding, setDeciding] = useState<number | null>(null);
    function decide(request: JoinRequest, approve: boolean): void {
        setDeciding(request.id);
        const args = { workspace: slug, joinRequest: request.id };
        router.post(onWorkspace(approve ? joinRequestRoutes.approve(args) : joinRequestRoutes.deny(args)).url, approve ? { role: requestRole(request) } : {}, {
            preserveScroll: true,
            onFinish: () => setDeciding(null),
        });
    }

    const inviteRoute = onWorkspace(invitationRoutes.store(slug));

    function togglePermission(value: string, checked: boolean): void {
        const current = roleForm.data.permissions;
        roleForm.setData('permissions', checked ? [...current, value] : current.filter((p) => p !== value));
    }

    return (
        <>
            <Head title={trans('Members')} />

            <div className="flex flex-col">
                {canManageMembers ? (
                    <Tile id="invite" title={trans('Invite people')} description={trans("They'll get an email with a link to join. Links expire after 7 days.")} icon={UserPlus}>
                        <Form action={inviteRoute.url} method="post" resetOnSuccess={['email']} options={{ preserveScroll: true }} className="flex flex-col gap-2">
                            {({ errors, processing, recentlySuccessful }) => (
                                <>
                                    <div className="flex flex-wrap items-end gap-2">
                                        <div className="grid min-w-56 grow gap-2">
                                            <Label htmlFor="invite-email" className="text-[13px]/5 font-medium text-(--ds-text-muted)">
                                                {trans('Email address')}
                                            </Label>
                                            <Input id="invite-email" type="email" name="email" required placeholder={trans('sam@company.com')} />
                                        </div>
                                        <div className="grid gap-2">
                                            <Label htmlFor="invite-role" className="text-[13px]/5 font-medium text-(--ds-text-muted)">
                                                {trans('Role')}
                                            </Label>
                                            <SelectMenu<string>
                                                id="invite-role"
                                                value={inviteRole}
                                                onValueChange={setInviteRole}
                                                name="role"
                                                options={inviteRoleOptions}
                                                className={cn(selectClass, 'h-9 min-w-32')}
                                            />
                                        </div>
                                        <SubmitButton label={trans('Send invite')} busyLabel="Sending…" doneLabel="Sent" size="md" className="h-9" processing={processing} done={recentlySuccessful} />
                                    </div>
                                    <InputError message={errors.email} />
                                    <InputError message={errors.role} />
                                    {!hasStaffRoles ? (
                                        <p className="text-xs/4 text-(--ds-text-faint)">{` ${trans('Member and Viewer roles are on Pro and Scale. On your plan, people join as Admins.')} `}</p>
                                    ) : null}
                                </>
                            )}
                        </Form>
                    </Tile>
                ) : null}

                <Tile
                    id="members"
                    title={trans('Members')}
                    icon={Users}
                    padded={false}
                    actions={<span className="rounded-md bg-(--ds-hover) px-1.75 py-px text-xs/4.5 font-medium text-(--ds-text-secondary) tabular-nums">{members.length}</span>}
                >
                    <ul className="ds-tile-rows">
                        {members.map((member) => (
                            <li key={member.id} className="ds-tile-row flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                                <Avatar className="size-8 shrink-0 rounded-full">
                                    {member.avatar ? <AvatarImage src={member.avatar} alt={member.name} /> : null}
                                    <AvatarFallback className="rounded-full bg-(--ds-hover) text-xs text-(--ds-text-secondary)">{getInitials(member.name)}</AvatarFallback>
                                </Avatar>
                                <div className="flex min-w-0 grow flex-col">
                                    <span className="truncate text-[13px]/5 font-medium">
                                        {member.name}
                                        {member.isYou ? <span className="font-normal text-(--ds-text-muted)">{` ${trans('(you)')} `}</span> : null}
                                    </span>
                                    <span className="truncate text-xs/4 text-(--ds-text-muted)">
                                        {member.email}
                                        {requireTwoFactor && !member.twoFactor ? <span className="ml-1 text-(--ds-amber)">{trans('· needs two-factor')}</span> : null}
                                    </span>
                                </div>

                                {member.scim ? (
                                    <span
                                        className="rounded-full border border-(--ds-border) px-1.75 py-px text-[11.5px]/4 text-(--ds-text-muted)"
                                        title={trans('Added by your identity provider. Its next sync can change a role you set here.')}
                                    >
                                        {trans('Managed by SCIM')}
                                    </span>
                                ) : null}

                                {canEdit(member) ? (
                                    <SelectMenu<string>
                                        value={roleValue(member.role, member.customRoleId)}
                                        options={memberRoleOptions(member)}
                                        className={selectClass}
                                        aria-label={trans('Role for :name', { name: String(member.name) })}
                                        onChange={(role) => changeRole(member, role)}
                                    />
                                ) : (
                                    <span className="rounded-md bg-(--ds-hover) px-1.75 py-px text-xs/4.5 font-medium text-(--ds-text-secondary)">
                                        {roleLabel(member.role, member.customRoleId)}
                                    </span>
                                )}

                                {member.role !== 'owner' && (member.isYou || canManageMembers) ? (
                                    <AppButton variant="danger" size="sm" onClick={() => removeMember(member)}>
                                        {member.isYou ? trans('Leave') : trans('Remove')}
                                    </AppButton>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                    {page.props.errors.member || page.props.errors.role ? (
                        <div className="px-5 pb-3">
                            <InputError message={page.props.errors.member} />
                            <InputError message={page.props.errors.role} />
                        </div>
                    ) : null}
                </Tile>

                {canManageMembers && joinRequests.length ? (
                    <Tile
                        id="join-requests"
                        title={trans('Waiting to join')}
                        description={trans('They signed in with Google on one of your domains and asked to join.')}
                        icon={UserPlus}
                        padded={false}
                    >
                        <ul className="ds-tile-rows">
                            {joinRequests.map((request) => (
                                <li key={request.id} className="ds-tile-row flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                                    <Avatar className="size-8 shrink-0 rounded-full">
                                        {request.avatar ? <AvatarImage src={request.avatar} alt={request.name} /> : null}
                                        <AvatarFallback className="rounded-full bg-(--ds-hover) text-xs text-(--ds-text-secondary)">{getInitials(request.name)}</AvatarFallback>
                                    </Avatar>
                                    <div className="flex min-w-0 grow flex-col">
                                        <span className="truncate text-[13px]/5 font-medium">{request.name}</span>
                                        <span className="truncate text-xs/4 text-(--ds-text-muted)" suppressHydrationWarning>
                                            {request.email}
                                            {request.askedAt ? ' ' + trans('· asked :date', { date: formatDate(request.askedAt) }) : null}
                                        </span>
                                    </div>
                                    <div className="w-36">
                                        <PickerMenu<string>
                                            id={`join-request-role-${request.id}`}
                                            value={requestRole(request)}
                                            options={joinRoleOptions}
                                            onValueChange={(value) => setRequestRoles((current) => ({ ...current, [request.id]: value }))}
                                        />
                                    </div>
                                    <div className="flex gap-1.5">
                                        <AppButton variant="primary" size="sm" disabled={deciding === request.id} onClick={() => decide(request, true)}>
                                            {trans('Let in')}
                                        </AppButton>
                                        <AppButton variant="quiet" size="sm" disabled={deciding === request.id} onClick={() => decide(request, false)}>
                                            {trans('Turn down')}
                                        </AppButton>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </Tile>
                ) : null}

                {invitations.length ? (
                    <Tile id="invites" title={trans('Pending invites')} icon={Mail} padded={false}>
                        <ul className="ds-tile-rows">
                            {invitations.map((invitation) => (
                                <li key={invitation.id} className="ds-tile-row flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                                    <div className="flex min-w-0 grow flex-col">
                                        <span className="truncate text-[13px]/5 font-medium">{invitation.email}</span>
                                        <span className="text-xs/4 text-(--ds-text-muted)" suppressHydrationWarning>
                                            {roleLabel(invitation.role, invitation.customRoleId)}
                                            {invitation.invitedBy ? ' ' + trans('· invited by :invitedBy', { invitedBy: invitation.invitedBy }) : null} ·{' '}
                                            <span className={cn(invitation.expired && 'text-(--ds-amber)')} suppressHydrationWarning>
                                                {invitation.expired ? 'expired' : `expires ${formatDate(invitation.expiresAt)}`}
                                            </span>
                                        </span>
                                    </div>
                                    {canManageMembers ? (
                                        <AppButton variant="quiet" size="sm" onClick={() => revoke(invitation)}>
                                            {` ${trans('Revoke')} `}
                                        </AppButton>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    </Tile>
                ) : null}

                {props.scim ? <ScimProvisioning workspaceName={workspace.name} scim={props.scim} roleOptions={joinRoleOptions} /> : null}

                <ExtensionSlot parts={slotParts} name="workspace/settings/Members/after-invitations" workspaceName={workspace.name} roleOptions={joinRoleOptions} />

                <Tile id="roles" title={trans('Roles')} icon={ShieldCheck}>
                    <dl className="grid gap-3 sm:grid-cols-2">
                        {roles.map((role) => (
                            <div key={role.value} className="ds-tile-inner px-4 py-3">
                                <dt className="flex items-center gap-2 text-[13px]/5 font-medium">
                                    {role.label}
                                    {role.staff && !hasStaffRoles ? <span className={proBadge}>{` ${trans('Pro')} `}</span> : null}
                                </dt>
                                <dd className="text-[13px]/5 text-(--ds-text-muted)">{role.description}</dd>
                            </div>
                        ))}
                    </dl>

                    <div className="mt-5 flex flex-col gap-3 border-t border-(--ds-divider) pt-5">
                        <div className="flex items-center justify-between gap-3">
                            <div className="flex flex-col">
                                <span className="flex items-center gap-2 text-[13px]/5 font-medium">
                                    {' ' + trans('Your roles')}
                                    {!hasCustomRoles && !selfHosted ? <span className={proBadge}>{trans('Scale')}</span> : null}
                                </span>
                                {selfHosted ? (
                                    <span className="text-[13px]/5 text-(--ds-text-muted)">
                                        {trans('Pick exactly what a role can do. If the workspace’s license is removed, people with these roles become Viewers.')}
                                        {!hasCustomRoles ? (
                                            <>
                                                {` ${trans('Custom roles need a ServerOS license.')} `}
                                                <Link href={licenseSettingsPath()} className="underline underline-offset-2">
                                                    {trans('Add one in Settings › License')}
                                                </Link>
                                            </>
                                        ) : null}
                                    </span>
                                ) : (
                                    <span className="text-[13px]/5 text-(--ds-text-muted)">
                                        {` ${trans('Pick exactly what a role can do. If the workspace leaves Scale, people with these roles become Viewers.')} `}
                                    </span>
                                )}
                            </div>
                            {hasCustomRoles && canManageMembers && !showRoleForm ? (
                                <AppButton size="sm" onClick={() => startRole(null)}>
                                    {` ${trans('Add role')} `}
                                </AppButton>
                            ) : null}
                        </div>

                        {showRoleForm ? (
                            <form className="ds-tile-inner flex flex-col gap-4 p-4" onSubmit={saveRole}>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <div className="grid gap-2">
                                        <Label htmlFor="role-name" className="text-[13px]/5 font-medium text-(--ds-text-muted)">
                                            {trans('Name')}
                                        </Label>
                                        <Input
                                            id="role-name"
                                            value={roleForm.data.name}
                                            onChange={(e) => roleForm.setData('name', e.target.value)}
                                            placeholder={trans('Billing manager')}
                                            required
                                        />
                                        <InputError message={roleForm.errors.name} />
                                    </div>
                                    <div className="grid gap-2">
                                        <Label htmlFor="role-description" className="text-[13px]/5 font-medium text-(--ds-text-muted)">
                                            {trans('Description')}
                                        </Label>
                                        <Input
                                            id="role-description"
                                            value={roleForm.data.description}
                                            onChange={(e) => roleForm.setData('description', e.target.value)}
                                            placeholder={trans('Optional')}
                                        />
                                    </div>
                                </div>
                                <fieldset className="flex flex-col gap-2">
                                    <legend className="mb-1 text-[13px]/5 font-medium text-(--ds-text-muted)">{` ${trans('Can do (everyone can view the workspace)')} `}</legend>
                                    {permissions.map((permission) => (
                                        <label key={permission.value} className="flex cursor-pointer items-center gap-2.5 text-[13px]/5">
                                            <input
                                                type="checkbox"
                                                value={permission.value}
                                                checked={roleForm.data.permissions.includes(permission.value)}
                                                onChange={(e) => togglePermission(permission.value, e.target.checked)}
                                                className="size-4 accent-[#3B7BFF]"
                                            />
                                            {permission.label}
                                        </label>
                                    ))}
                                    <InputError message={roleForm.errors.permissions} />
                                </fieldset>
                                <div className="flex justify-end gap-2">
                                    <AppButton variant="quiet" size="sm" type="button" onClick={() => setShowRoleForm(false)}>
                                        {` ${trans('Cancel')} `}
                                    </AppButton>
                                    <AppButton variant="primary" size="sm" type="submit" disabled={roleForm.processing}>
                                        {editing ? trans('Save role') : trans('Add role')}
                                    </AppButton>
                                </div>
                            </form>
                        ) : null}

                        {customRoles.length ? (
                            <ul className="grid gap-3 sm:grid-cols-2">
                                {customRoles.map((role) => (
                                    <li key={role.id} className={cn('ds-tile-inner flex flex-col gap-1.5 px-4 py-3', !hasCustomRoles && 'opacity-60')}>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-[13px]/5 font-medium">{role.name}</span>
                                            {hasCustomRoles && canManageMembers ? (
                                                <span className="flex gap-1">
                                                    <button
                                                        type="button"
                                                        className="cursor-pointer rounded-md p-1 text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text)"
                                                        aria-label={trans('Edit :name', { name: String(role.name) })}
                                                        onClick={() => startRole(role)}
                                                    >
                                                        <Pencil className="size-3.5" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="cursor-pointer rounded-md p-1 text-(--ds-text-muted) hover:bg-(--ds-red)/10 hover:text-(--ds-red)"
                                                        aria-label={trans('Delete :name', { name: String(role.name) })}
                                                        onClick={() => deleteRole(role)}
                                                    >
                                                        <Trash2 className="size-3.5" />
                                                    </button>
                                                </span>
                                            ) : null}
                                        </div>
                                        {role.description ? <span className="text-[13px]/5 text-(--ds-text-muted)">{role.description}</span> : null}
                                        <span className="text-xs/4 text-(--ds-text-secondary)">
                                            {role.permissions.length ? role.permissions.map(permissionLabel).join(' · ') : trans('View only')}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                    </div>
                </Tile>
            </div>
        </>
    );
}
