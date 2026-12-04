/** Laravel\Fortify\Actions\GenerateNewRecoveryCodes: eight fresh codes, then RecoveryCodesGenerated. */
import { Event } from '@/server/events';
import { RecoveryCodesGenerated } from '@/server/events/framework';
import { encrypt } from '@/server/laravel/encrypter';
import type { User } from '@/server/models/User';
import { eightRecoveryCodes } from '../RecoveryCode';

export async function GenerateNewRecoveryCodes(user: User): Promise<void> {
    await user.forceFill({ two_factor_recovery_codes: encrypt(JSON.stringify(eightRecoveryCodes())) }).save();

    await Event.dispatch(new RecoveryCodesGenerated(user));
}
