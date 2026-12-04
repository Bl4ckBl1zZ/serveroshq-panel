/** Laravel\Passkeys\Actions\DeletePasskey: delete, then PasskeyDeleted. */
import { Event } from '@/server/events';
import { PasskeyDeleted } from '@/server/events/framework';
import type { Passkey } from '@/server/models/Passkey';
import type { User } from '@/server/models/User';

export class DeletePasskey {
    static phpClass = 'Laravel\\Passkeys\\Actions\\DeletePasskey';

    async __invoke(user: User, passkey: Passkey): Promise<void> {
        await passkey.delete();
        await Event.dispatch(new PasskeyDeleted(user, passkey));
    }
}
