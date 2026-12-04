/** resources/js/composables/useTwoFactorAuth.ts */
import { useSyncExternalStore } from 'react';
import { errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { useHttp } from '@/ui/lib/inertia';
import { qrCode, recoveryCodes, secretKey } from '@/ui/routes/two-factor';

export type UseTwoFactorAuthReturn = {
    qrCodeSvg: string | null;
    manualSetupKey: string | null;
    recoveryCodesList: string[];
    errors: string[];
    hasSetupData: boolean;
    clearSetupData: () => void;
    clearErrors: () => void;
    clearTwoFactorAuthData: () => void;
    fetchQrCode: () => Promise<void>;
    fetchSetupKey: () => Promise<void>;
    fetchSetupData: () => Promise<void>;
    fetchRecoveryCodes: () => Promise<void>;
};

type State = {
    errors: string[];
    manualSetupKey: string | null;
    qrCodeSvg: string | null;
    recoveryCodesList: string[];
};

// Shared by every caller, like the module-level refs in Vue. Each change
// replaces `state`, so useSyncExternalStore sees a new snapshot.
let state: State = {
    errors: [],
    manualSetupKey: null,
    qrCodeSvg: null,
    recoveryCodesList: [],
};

const initial = state;
const listeners = new Set<() => void>();

function set(patch: Partial<State>): void {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function pushError(message: string): void {
    set({ errors: [...state.errors, message] });
}

const clearErrors = (): void => {
    set({ errors: [] });
};

const clearSetupData = (): void => {
    set({ manualSetupKey: null, qrCodeSvg: null });
    clearErrors();
};

const clearTwoFactorAuthData = (): void => {
    clearSetupData();
    clearErrors();
    set({ recoveryCodesList: [] });
};

export const useTwoFactorAuth = (): UseTwoFactorAuthReturn => {
    const http = useHttp();
    const current = useSyncExternalStore(
        subscribe,
        () => state,
        () => initial,
    );

    const fetchQrCode = async (): Promise<void> => {
        try {
            const { svg } = (await http.submit(qrCode.get())) as {
                svg: string;
                url: string;
            };

            set({ qrCodeSvg: svg });
        } catch (cause) {
            pushError(errorMessage(cause, trans('Couldn’t load the QR code.')));
            set({ qrCodeSvg: null });
        }
    };

    const fetchSetupKey = async (): Promise<void> => {
        try {
            const { secretKey: key } = (await http.submit(secretKey.get())) as {
                secretKey: string;
            };

            set({ manualSetupKey: key });
        } catch (cause) {
            pushError(errorMessage(cause, trans('Couldn’t load the setup key.')));
            set({ manualSetupKey: null });
        }
    };

    const fetchRecoveryCodes = async (): Promise<void> => {
        try {
            clearErrors();
            set({ recoveryCodesList: (await http.submit(recoveryCodes.get())) as string[] });
        } catch (cause) {
            pushError(errorMessage(cause, trans('Couldn’t load the recovery codes.')));
            set({ recoveryCodesList: [] });
        }
    };

    const fetchSetupData = async (): Promise<void> => {
        try {
            clearErrors();
            await Promise.all([fetchQrCode(), fetchSetupKey()]);
        } catch {
            set({ qrCodeSvg: null, manualSetupKey: null });
        }
    };

    return {
        qrCodeSvg: current.qrCodeSvg,
        manualSetupKey: current.manualSetupKey,
        recoveryCodesList: current.recoveryCodesList,
        errors: current.errors,
        hasSetupData: current.qrCodeSvg !== null && current.manualSetupKey !== null,
        clearSetupData,
        clearErrors,
        clearTwoFactorAuthData,
        fetchQrCode,
        fetchSetupKey,
        fetchSetupData,
        fetchRecoveryCodes,
    };
};

/** The store as it is now (for code that runs after an await). */
export function twoFactorAuthState(): Readonly<State> {
    return state;
}
