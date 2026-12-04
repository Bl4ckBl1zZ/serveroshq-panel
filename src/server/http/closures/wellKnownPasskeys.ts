/**
 * routes/settings.php: `GET .well-known/passkey-endpoints` (well-known.passkeys), the
 * W3C passkey endpoints document: where to add and manage passkeys.
 */
import { route } from '@/server/http/router';
import { JsonResponse } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';

export const routeKey = 'well-known.passkeys';

export const handler: Handler = () =>
    new JsonResponse({
        enroll: route('security.edit'),
        manage: route('security.edit'),
    });
