/** resources/js/lib/celebrate.ts */
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import confetti from 'canvas-confetti';
import { toast } from '@/ui/lib/toast';

export function burst(): void {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const colors = ['#3B7BFF', '#8DB4FF', '#1C4BB0', '#22C55E', '#F5F5F5'];
    const shared = {
        particleCount: 90,
        spread: 70,
        startVelocity: 55,
        ticks: 220,
        gravity: 1.05,
        scalar: 0.9,
        colors,
        disableForReducedMotion: true,
    };

    void confetti({ ...shared, angle: 60, origin: { x: 0, y: 0.9 } });
    void confetti({ ...shared, angle: 120, origin: { x: 1, y: 0.9 } });
    window.setTimeout(() => {
        void confetti({
            ...shared,
            particleCount: 60,
            spread: 110,
            startVelocity: 35,
            origin: { x: 0.5, y: 0.6 },
        });
    }, 280);
}

export function initializeCelebrate(): void {
    router.on('navigate', (event) => {
        if (event.detail.page.props.celebrate !== true) return;
        window.setTimeout(() => {
            burst();
            const plan = (
                event.detail.page.props.workspace as
                    | { billing?: { planLabel?: string | null } }
                    | undefined
            )?.billing?.planLabel;
            toast.success(
                plan
                    ? trans('Your :plan trial has started. Welcome to ServerOS.', { plan })
                    : trans('Your trial has started. Welcome to ServerOS.'),
            );
        }, 450);
    });
}
