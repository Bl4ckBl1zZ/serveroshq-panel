/** resources/js/lib/flashToast.ts */
import { router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import type { FlashToast } from '@/ui/types/ui';

export function initializeFlashToast(): void {
    router.on('flash', (event) => {
        const flash = (event as CustomEvent).detail?.flash;
        const data = flash?.toast as FlashToast | undefined;

        if (!data) {
            return;
        }

        toast[data.type](
            data.message,
            data.id === undefined ? undefined : { id: data.id },
        );
    });
}
