/** app/Enums ported as const objects: same case names, backing values and methods. */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as enums from '@/server/enums';
import { BillingInterval, Currency, Feature, Limit, MachineEnvironment, Plan, ValueError, WorkspacePermission, WorkspaceRole } from '@/server/enums';

/** app/Enums/*.php's `case Name = 'value';` lines, frozen by port/scripts/freeze-laravel-fixtures.mjs. */
const phpEnums = (JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/laravel-source/enums.json'), 'utf8')) as { enums: Record<string, Record<string, string>> }).enums;

describe('enums', () => {
    it.each(Object.keys(phpEnums))('%s has the PHP cases and values', (name) => {
        const cases = phpEnums[name];
        const ported = (enums as Record<string, unknown>)[name] as Record<string, unknown> & { cases(): unknown[]; phpClass: string };
        expect(ported.phpClass).toBe(`App\\Enums\\${name}`);
        for (const [caseName, value] of Object.entries(cases)) expect(ported[caseName], caseName).toBe(value);
        expect(ported.cases()).toEqual(Object.values(cases));
    });

    it('has from, tryFrom and nameOf', () => {
        expect(Plan.from('pro')).toBe(Plan.Pro);
        expect(Plan.tryFrom('nope')).toBeNull();
        expect(() => Plan.from('nope')).toThrow(ValueError);
        expect(Plan.nameOf('starter')).toBe('Essential');
        expect(BillingInterval.cases()).toEqual(['monthly', 'annual']);
        expect(MachineEnvironment.tryFrom('staging')).toBe('staging');
        expect(Feature.from('sso')).toBe(Feature.Sso);
        expect(Limit.AppCopies).toBe('app_copies');
    });

    it('ports the Plan methods', () => {
        expect(Plan.cases().map((p) => [Plan.label(p), Plan.machineLimit(p), Plan.mcpCallLimit(p), Plan.minMonitorInterval(p)])).toEqual([
            ['Essential', 2, 500, 180],
            ['Pro', 10, 2500, 60],
            ['Scale', 25, 10000, 30],
        ]);
        expect(Plan.features(Plan.Essential)).toContain('Single sign-on, SCIM and custom roles');
        expect(Plan.summary(Plan.Business, (s) => `[${s}]`)).toBe('[For agencies and MSPs.]');
    });

    it('ports the role, permission and currency methods', () => {
        expect(WorkspaceRole.can(WorkspaceRole.Admin, WorkspacePermission.ManageBilling)).toBe(false);
        expect(WorkspaceRole.isStaffRole(WorkspaceRole.Viewer)).toBe(true);
        expect(WorkspaceRole.assignable()).toEqual(['admin', 'member', 'viewer']);
        expect(WorkspaceRole.description(WorkspaceRole.Owner, false)).toBe('Full access, including billing.');
        expect(WorkspacePermission.offered(true)).not.toContain(WorkspacePermission.ManageBilling);
        expect(WorkspacePermission.label(WorkspacePermission.ManageMembers)).toBe('Invite and manage members');
        expect([Currency.forCountry('de'), Currency.forCountry('US'), Currency.forCountry(null)]).toEqual(['EUR', 'USD', 'GBP']);
        expect(Currency.symbol(Currency.EUR)).toBe('€');
    });
});
