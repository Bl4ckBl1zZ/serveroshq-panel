/**
 * App\Support\Security\Cvss (app/Support/Security/Cvss.php): the CVSS 3.x base score
 * from its vector, as FIRST's specification works it out. OSV gives vectors, not scores.
 */
const WEIGHTS = {
    AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 } as Record<string, number>,
    AC: { L: 0.77, H: 0.44 } as Record<string, number>,
    UI: { N: 0.85, R: 0.62 } as Record<string, number>,
    CIA: { H: 0.56, L: 0.22, N: 0.0 } as Record<string, number>,
};

/** PHP round() for positive values: half away from zero. */
function phpRound(value: number): number {
    return Math.sign(value) * Math.round(Math.abs(value));
}

export const Cvss = {
    phpClass: 'App\\Support\\Security\\Cvss',

    score(vector: string | null | undefined): number | null {
        if (typeof vector !== 'string' || !/^CVSS:3\.[01]\//.test(vector)) return null;

        const m: Record<string, string | null> = {};
        for (const part of vector.slice(9).split('/')) {
            const at = part.indexOf(':');
            const key = at === -1 ? part : part.slice(0, at);
            m[key] = at === -1 ? null : part.slice(at + 1);
        }
        for (const key of ['AV', 'AC', 'PR', 'UI', 'S', 'C', 'I', 'A']) {
            if (m[key] === undefined || m[key] === null) return null;
        }

        const changed = m.S === 'C';
        const pr = m.PR === 'N' ? 0.85 : m.PR === 'L' ? (changed ? 0.68 : 0.62) : m.PR === 'H' ? (changed ? 0.5 : 0.27) : null;
        const av = WEIGHTS.AV[m.AV!] ?? null;
        const ac = WEIGHTS.AC[m.AC!] ?? null;
        const ui = WEIGHTS.UI[m.UI!] ?? null;
        const c = WEIGHTS.CIA[m.C!] ?? null;
        const i = WEIGHTS.CIA[m.I!] ?? null;
        const a = WEIGHTS.CIA[m.A!] ?? null;
        if (pr === null || av === null || ac === null || ui === null || c === null || i === null || a === null) return null;

        const iss = 1 - (1 - c) * (1 - i) * (1 - a);
        const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
        const exploitability = 8.22 * av * ac * pr * ui;

        if (impact <= 0) return 0.0;

        return roundUp(Math.min((changed ? 1.08 : 1) * (impact + exploitability), 10));
    },
};

/** CVSS 3.1's round up to one decimal, without float noise. */
function roundUp(value: number): number {
    const int = phpRound(value * 100000);
    return int % 10000 === 0 ? int / 100000 : (Math.floor(int / 10000) + 1) / 10;
}
