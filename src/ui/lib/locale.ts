/** resources/js/lib/locale.ts */
import { router } from '@/ui/lib/inertia';

export function changeLocale(locale: string): void {
    router.post(
        '/locale',
        { locale },
        {
            preserveScroll: true,
            preserveState: true,
            onSuccess: () => window.location.reload(),
        },
    );
}
