/** resources/js/components/ManagePasskeys.vue */
import PasskeyItem from '@/ui/components/PasskeyItem';
import PasskeyRegister from '@/ui/components/PasskeyRegister';
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarKeyRound as KeyRound } from '@/ui/lib/solarIcons';
import { destroy } from '@/ui/routes/passkey';
import type { Passkey } from '@/ui/types';

export type Props = {
    canManagePasskeys?: boolean;
    passkeys?: Passkey[];
    /** Falls through to the Tile, like Vue's attribute fallthrough. */
    id?: string;
};

const handleDelete = (id: number, onFinish: () => void) => {
    router.delete(destroy.url(id), {
        preserveScroll: true,
        onFinish,
    });
};

const handleRegisterSuccess = () => {
    router.reload();
};

export default function ManagePasskeys({ canManagePasskeys = false, passkeys = [], id }: Props) {
    if (!canManagePasskeys) {
        return null;
    }

    return (
        <Tile id={id} title={trans('Passkeys')} description={trans('Sign in with Touch ID, Face ID, Windows Hello or a security key instead of a password.')} icon={KeyRound} padded={false}>
            {passkeys.length ? (
                <div className="divide-y divide-(--ds-divider)">
                    {passkeys.map((passkey) => (
                        <PasskeyItem key={passkey.id} passkey={passkey} onRemove={handleDelete} />
                    ))}
                </div>
            ) : (
                <p className="px-4.5 py-6 text-[13px]/5 text-(--ds-text-muted)">{trans('No passkeys yet. Add one to sign in without a password.')}</p>
            )}

            <div className="border-t border-(--ds-divider) px-4.5 py-4">
                <PasskeyRegister onSuccess={handleRegisterSuccess} />
            </div>
        </Tile>
    );
}
