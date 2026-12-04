/**
 * App\Support\Security\Posture (app/Support/Security/Posture.php): a machine's security
 * checks, its score out of what could be checked, and a grade.
 *
 *   await Posture.report(machine, policy?)   // {state, score, grade, seenAt, checks}
 *
 * report() is async because the machine's policy is read from the database.
 */
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import { Firewall, type FirewallView } from '@/server/support/Firewall';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { SecurityFacts } from './SecurityFacts';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface PostureCheck {
    key: string;
    severity: Severity;
    status: 'pass' | 'fail' | 'unknown';
    params: Record<string, string | number>;
}

export interface PostureReport {
    state: string;
    score: number | null;
    grade: string | null;
    seenAt: string | null;
    checks: PostureCheck[];
}

const WEIGHTS: Record<Severity, number> = { critical: 10, high: 5, medium: 2, low: 1 };
const CLEARTEXT_PORTS: Record<number, string> = { 21: 'FTP', 23: 'Telnet', 512: 'rexec', 513: 'rlogin', 514: 'rsh' };
const RANK = { fail: 0, unknown: 1, pass: 2 } as const;

function check(key: string, severity: Severity, passed: boolean | null, params: Record<string, string | number> = {}): PostureCheck {
    return { key, severity, status: passed === true ? 'pass' : passed === false ? 'fail' : 'unknown', params };
}

function sshPassword(facts: SecurityFacts): PostureCheck {
    const password = facts.passwordSignIn();
    return check('ssh_password', 'medium', password === null ? null : !password);
}

function sshRoot(facts: SecurityFacts): PostureCheck {
    if (facts.permitRootLogin === null) return check('ssh_root', 'high', null);
    return check('ssh_root', 'high', facts.permitRootLogin !== 'yes' || facts.passwordSignIn() === false);
}

function signIns(facts: SecurityFacts): PostureCheck {
    if (facts.failedSignIns === null) return check('sign_ins', 'medium', null);
    return check('sign_ins', 'medium', facts.failedSignIns < Posture.FAILED_SIGN_INS || facts.passwordSignIn() === false, {
        failed: facts.failedSignIns,
        sources: facts.failedSources,
        root: facts.failedAsRoot,
        minutes: facts.windowMinutes,
    });
}

function exposed(machine: Machine, view: FirewallView | null): PostureCheck {
    if (view === null) return check('exposed', 'high', null);
    const found = Firewall.exposedDatabases(machine, view).map((p) => `${p.what} (${p.port}/${p.proto})`);
    return check('exposed', 'high', found.length === 0, { services: found.join(', ') });
}

function cleartext(view: FirewallView | null): PostureCheck {
    if (view === null) return check('cleartext', 'high', null);
    const found: string[] = [];
    for (const port of view.ports) {
        if (port.proto === 'tcp' && Object.hasOwn(CLEARTEXT_PORTS, port.port) && Firewall.REACHABLE.includes(port.exposure)) {
            found.push(`${CLEARTEXT_PORTS[port.port]} (${port.port}/tcp)`);
        }
    }
    return check('cleartext', 'high', found.length === 0, { services: found.join(', ') });
}

function firewall(machine: Machine): PostureCheck {
    const active = Firewall.report(machine)?.active ?? null;
    return check('firewall', 'low', typeof active === 'boolean' ? active : null);
}

function securityUpdates(machine: Machine): PostureCheck {
    if (machine.updates_checked_at == null) return check('security_updates', 'medium', null);
    const count = Number(machine.security_updates_count ?? 0) | 0;
    return check('security_updates', 'medium', count === 0, { count });
}

function autoUpdates(facts: SecurityFacts): PostureCheck {
    return check('auto_updates', 'low', facts.autoUpdates);
}

function reboot(machine: Machine): PostureCheck {
    if (machine.updates_checked_at == null) return check('reboot', 'low', null);
    return check('reboot', 'low', !machine.reboot_required);
}

function state(machine: Machine, checks: PostureCheck[], watching: boolean): string {
    const known = checks.filter((c) => c.status !== 'unknown');
    if (known.length === 0) return 'waiting';
    if (machine.last_seen_at == null || machine.last_seen_at.lt(now().subHours(Posture.STALE_AFTER_HOURS))) return 'stale';
    if (!watching) return 'watch_off';
    if (checks.some((c) => c.status === 'unknown' && WEIGHTS[c.severity] >= WEIGHTS.high)) return 'incomplete';
    return 'scored';
}

export const Posture = {
    phpClass: 'App\\Support\\Security\\Posture',
    WEIGHTS,
    CLEARTEXT_PORTS,
    FAILED_SIGN_INS: 20,
    STALE_AFTER_HOURS: 24,

    async report(machine: Machine, policy: MachinePolicy | null = null): Promise<PostureReport> {
        const watching = Boolean((policy ?? (await MachinePolicies.for(machine))).security_watch);
        const facts = watching ? SecurityFacts.of(machine) : new SecurityFacts();
        const view = Firewall.view(machine);

        const checks = [
            sshPassword(facts),
            sshRoot(facts),
            signIns(facts),
            exposed(machine, view),
            cleartext(view),
            firewall(machine),
            securityUpdates(machine),
            autoUpdates(facts),
            reboot(machine),
        ];
        checks.sort((a, b) => RANK[a.status] - RANK[b.status] || -WEIGHTS[a.severity] - -WEIGHTS[b.severity]);

        const st = state(machine, checks, watching);
        const score = st === 'scored' ? Posture.score(checks) : null;

        return {
            state: st,
            score,
            grade: score === null ? null : Posture.grade(score),
            seenAt: machine.last_seen_at?.toIso8601String() ?? null,
            checks,
        };
    },

    score(checks: PostureCheck[]): number {
        let possible = 0;
        let lost = 0;
        for (const c of checks) {
            if (c.status === 'unknown') continue;
            possible += WEIGHTS[c.severity];
            lost += c.status === 'fail' ? WEIGHTS[c.severity] : 0;
        }
        return possible === 0 ? 0 : Math.round((100 * (possible - lost)) / possible);
    },

    grade(score: number): string {
        if (score >= 90) return 'A';
        if (score >= 80) return 'B';
        if (score >= 70) return 'C';
        if (score >= 60) return 'D';
        return 'F';
    },

    serious(c: PostureCheck): boolean {
        return c.status === 'fail' && WEIGHTS[c.severity] >= WEIGHTS.high;
    },
};
