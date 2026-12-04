/** The users the e2e specs sign in as (created by scripts/seed.ts and e2e/fixtures.ts). */
export const MAIN_USER = { email: 'test@example.com', password: 'password' };

/** Staff with two-factor on, for the pulse spec (e2e/pulseData.ts). */
export const PULSE_ADMIN = {
    email: 'pulse@example.com',
    password: 'password',
    totpSecret: 'KRSXG5CTMVRXEZLUKN2XAZLDOJSXIZLU',
};

/**
 * Not staff, for the pulse spec's refusal check (e2e/pulseData.ts). Its own email keeps that
 * sign-in out of MAIN_USER's login throttle (five a minute, ten in five minutes, per email and IP),
 * which the other specs spend.
 */
export const PULSE_MEMBER = { email: 'pulse-member@example.com', password: 'password' };

export const SECURITY_USER = {
    email: 'security@example.com',
    password: 'password',
    /** Base32 TOTP secret, as Fortify stores it (encrypted). */
    totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
    recoveryCode: 'e2erecover-0000000001',
    passkey: 'Old laptop',
};
