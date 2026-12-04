/**
 * Laravel\Fortify\RecoveryCode: Str::random(10).'-'.Str::random(10), unless a
 * generator was set (Fortify::$recoveryCodeGenerator, `generateRecoveryCodesUsing`).
 */
import { Str } from '@/server/laravel/str';

export const RecoveryCode = {
    generator: null as (() => string) | null,

    generate(): string {
        if (RecoveryCode.generator) return RecoveryCode.generator();
        return `${Str.random(10)}-${Str.random(10)}`;
    },

    /** Fortify::generateRecoveryCodesUsing(). */
    generateUsing(callback: (() => string) | null): void {
        RecoveryCode.generator = callback;
    },
};

/** Collection::times(8, fn () => RecoveryCode::generate())->all(). */
export function eightRecoveryCodes(): string[] {
    return Array.from({ length: 8 }, () => RecoveryCode.generate());
}
