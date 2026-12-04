/**
 * App\Support\Security\SecurityFacts (app/Support/Security/SecurityFacts.php): the daemon's
 * security report (`facts.security`) as typed values.
 */
import type { Machine } from '@/server/models/Machine';

type Bag = Record<string, unknown>;

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object';

export class SecurityFacts {
    static phpClass = 'App\\Support\\Security\\SecurityFacts';

    constructor(
        public readonly passwordAuthentication: boolean | null = null,
        public readonly permitRootLogin: string | null = null,
        public readonly keyboardInteractive = false,
        public readonly usePam = false,
        public readonly failedSignIns: number | null = null,
        public readonly failedSources = 0,
        public readonly failedAsRoot = 0,
        public readonly windowMinutes = 60,
        public readonly autoUpdates: boolean | null = null,
    ) {}

    static of(machine: Machine): SecurityFacts {
        const security = (machine.facts as Bag | null)?.security ?? null;
        if (!isBag(security)) return new SecurityFacts();
        const ssh = isBag(security.ssh) ? security.ssh : {};
        const logins = isBag(security.logins) ? security.logins : {};
        const root = ssh.permit_root_login ?? null;

        return new SecurityFacts(
            SecurityFacts.bool(ssh.password_authentication),
            typeof root === 'string' && root !== '' ? root.toLowerCase() : null,
            ssh.kbd_interactive_authentication === true,
            ssh.use_pam === true,
            SecurityFacts.int(logins.failed),
            SecurityFacts.int(logins.sources) ?? 0,
            SecurityFacts.int(logins.root) ?? 0,
            Math.max(1, Math.trunc((SecurityFacts.int(logins.window_secs) ?? 3600) / 60)),
            SecurityFacts.bool(security.auto_updates),
        );
    }

    /** Whether SSH takes a password: PasswordAuthentication, or keyboard-interactive through PAM. */
    passwordSignIn(): boolean | null {
        if (this.keyboardInteractive && this.usePam) return true;
        return this.passwordAuthentication;
    }

    private static bool(value: unknown): boolean | null {
        return typeof value === 'boolean' ? value : null;
    }

    /** is_int: a JSON number without a fraction. */
    private static int(value: unknown): number | null {
        return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
    }
}
