/** tests/Feature/Scim/ScimFilterPatchTest.php */
import { expect, test } from 'vitest';
import { Scim } from '@/server/scim/Scim';
import { ScimException } from '@/server/scim/ScimException';
import { ScimFilter } from '@/server/scim/ScimFilter';
import { ScimPatch } from '@/server/scim/ScimPatch';
import { ScimPath } from '@/server/scim/ScimPath';
import type { ScimObject } from '@/server/scim/php';
import { pestTest } from '@tests/harness';

function scimSampleUser(): ScimObject {
    return {
        id: 'abc',
        externalId: 'Ext-1',
        userName: 'Ada@Acme.com',
        name: { givenName: 'Ada', familyName: 'Example' },
        active: true,
        emails: [
            { value: 'ada@home.net', type: 'home' },
            { value: 'ada@acme.com', type: 'work', primary: true },
        ],
        [Scim.ENTERPRISE_USER]: { department: 'Engines' },
        meta: { lastModified: '2026-10-01T00:00:00+00:00' },
    };
}

function scimMatches(filter: string): boolean {
    return ScimFilter.matches(ScimFilter.parse(filter), scimSampleUser());
}

pestTest(
    'filters match the way SCIM says',
    [
        ['userName eq "ada@acme.com"', true],
        ['USERNAME EQ "ADA@ACME.COM"', true],
        ['externalId eq "ext-1"', false],
        ['externalId eq "Ext-1"', true],
        ['name.givenName sw "Ad"', true],
        ['name.familyName co "xamp"', true],
        ['userName ew "@acme.com"', true],
        ['userName ne "ada@acme.com"', false],
        ['active eq true', true],
        ['active eq false', false],
        ['title pr', false],
        ['emails pr', true],
        ['emails[type eq "work"].value eq "ada@acme.com"', true],
        ['emails[type eq "home"].value eq "ada@acme.com"', false],
        ['emails[type eq "work" and value co "acme"]', true],
        ['emails eq "ada@home.net"', true],
        ['emails.value eq "ada@acme.com"', true],
        ['urn:ietf:params:scim:schemas:core:2.0:User:userName eq "ada@acme.com"', true],
        ['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department eq "engines"', true],
        ['userName eq "x" or name.givenName eq "Ada"', true],
        ['userName eq "x" or name.givenName eq "Ada" and active eq false', false],
        ['(userName eq "x" or name.givenName eq "Ada") and active eq true', true],
        ['not (active eq true)', false],
        ['meta.lastModified gt "2026-01-01T00:00:00+00:00"', true],
        ['userName eq "with \\"quotes\\""', false],
    ] as [string, boolean][],
    (filter: string, expected: boolean) => {
        expect(scimMatches(filter)).toBe(expected);
    },
);

pestTest(
    'bad filters say so',
    [[''], ['userName'], ['userName like "x"'], ['userName eq'], ['userName eq "x" and'], ['(userName eq "x"'], ['userName eq unquoted'], ['userName eq "never closed']] as [string][],
    (filter: string) => {
        let thrown: unknown = null;
        try {
            ScimFilter.parse(filter);
        } catch (e) {
            thrown = e;
        }
        expect(thrown).toBeInstanceOf(ScimException);
        expect((thrown as ScimException).scimType).toBe('invalidFilter');
    },
);

test('the equalities a filter insists on are found, for narrowing queries', () => {
    expect(ScimFilter.equalityOn(ScimFilter.parse('userName eq "a" and externalId eq "b"'), 'externalid')).toBe('b');
    expect(ScimFilter.equalityOn(ScimFilter.parse('userName eq "a" or externalId eq "b"'), 'externalId')).toBeNull();
    expect(ScimFilter.equalityOn(ScimFilter.parse('not (userName eq "a")'), 'userName')).toBeNull();
});

test('paths parse, with schemas, sub-attributes and filters', () => {
    const plain = ScimPath.parse('name.givenName');
    const filtered = ScimPath.parse('emails[type eq "work"].value');
    const extension = ScimPath.parse('urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:manager.value');
    const core = ScimPath.parse('urn:ietf:params:scim:schemas:core:2.0:User:active');

    expect([plain.attr, plain.sub]).toEqual(['name', 'givenName']);
    expect([filtered.attr, filtered.filterSub, filtered.filter?.type]).toEqual(['emails', 'value', 'cmp']);
    expect([extension.schema, extension.attr, extension.sub]).toEqual([Scim.ENTERPRISE_USER, 'manager', 'value']);
    expect([core.schema, core.attr]).toEqual([null, 'active']);
    expect(() => ScimPath.parse('emails[type eq "work"')).toThrow(ScimException);
    expect(() => ScimPath.parse('bad name')).toThrow(ScimException);
});

function scimApply(resource: ScimObject, ...operations: ScimObject[]): ScimObject {
    return ScimPatch.apply(resource, { schemas: [Scim.PATCH], Operations: operations });
}

test('patch operations change what they should', () => {
    const user = scimSampleUser();

    expect(scimApply(user, { op: 'replace', path: 'name.givenName', value: 'Jordan' }).name).toEqual({ givenName: 'Jordan', familyName: 'Example' });
    expect(scimApply(user, { op: 'replace', path: 'name', value: { givenName: 'A' } }).name).toEqual({ givenName: 'A', familyName: 'Example' });
    expect((scimApply(user, { op: 'replace', path: 'emails[type eq "work"].value', value: 'new@acme.com' }).emails as unknown[])[1]).toEqual({
        value: 'new@acme.com',
        type: 'work',
        primary: true,
    });
    expect(scimApply(user, { op: 'remove', path: 'emails[type eq "home"]' }).emails).toHaveLength(1);
    expect(scimApply(user, { op: 'add', path: 'emails', value: [{ value: 'x@y.com', type: 'other' }] }).emails).toHaveLength(3);
    expect(scimApply(user, { op: 'add', path: 'emails', value: [{ value: 'ADA@home.net', primary: false }] }).emails).toHaveLength(2);
    expect(scimApply(user, { op: 'remove', path: 'name.familyName' }).name).toEqual({ givenName: 'Ada' });
    expect(scimApply(user, { op: 'remove', path: 'emails' })).not.toHaveProperty('emails');
    expect(scimApply(user, { op: 'replace', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department', value: 'Maths' })[Scim.ENTERPRISE_USER]).toEqual({
        department: 'Maths',
    });
    expect(Object.keys(scimApply(user, { op: 'remove', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department' }))).not.toContain(Scim.ENTERPRISE_USER);
});

test('patch value objects work without a path, in every shape providers send', () => {
    const user = scimSampleUser();

    const patched = scimApply(user, {
        op: 'replace',
        value: {
            active: false,
            'name.familyName': 'Stone',
            'emails[type eq "work"].value': 'stone@acme.com',
            id: 'ignored',
            [Scim.ENTERPRISE_USER]: { costCenter: '7' },
            [Scim.ENTERPRISE_USER + ':division']: 'R&D',
            [Scim.USER]: { nickName: 'Ada' },
        },
    });

    expect(patched.active).toBe(false);
    expect(patched.id).toBe('abc');
    expect((patched.name as ScimObject).familyName).toBe('Stone');
    expect(((patched.emails as ScimObject[])[1] as ScimObject).value).toBe('stone@acme.com');
    expect(patched.nickName).toBe('Ada');
    expect(patched[Scim.ENTERPRISE_USER]).toEqual({ department: 'Engines', costCenter: '7', division: 'R&D' });
});

test('a replace through a filter that matches nothing makes the element', () => {
    const patched = scimApply({ userName: 'x' }, { op: 'replace', path: 'emails[type eq "work"].value', value: 'x@acme.com' });

    expect(patched.emails).toEqual([{ type: 'work', value: 'x@acme.com' }]);
});

test('group members are added and removed by value', () => {
    const group = { displayName: 'Ops', members: [{ value: 'a' }, { value: 'b' }] };

    expect(scimApply(group, { op: 'add', path: 'members', value: [{ value: 'c' }, { value: 'a' }] }).members).toEqual([{ value: 'a' }, { value: 'b' }, { value: 'c' }]);
    expect(scimApply(group, { op: 'remove', path: 'members[value eq "a"]' }).members).toEqual([{ value: 'b' }]);
    expect(scimApply(group, { op: 'remove', path: 'members', value: [{ value: 'b' }] }).members).toEqual([{ value: 'a' }]);
    expect(scimApply(group, { op: 'replace', path: 'members', value: [{ value: 'z' }] }).members).toEqual([{ value: 'z' }]);
    expect(scimApply(group, { op: 'remove', path: 'members' })).not.toHaveProperty('members');
    expect(scimApply({ displayName: 'Empty' }, { op: 'add', path: 'members', value: [{ value: 'a' }] }).members).toEqual([{ value: 'a' }]);
});

test('booleans come as providers send them', () => {
    expect(Scim.bool('False')).toBe(false);
    expect(Scim.bool('TRUE', false)).toBe(true);
    expect(Scim.bool(false)).toBe(false);
    expect(Scim.bool(null)).toBe(true);
    expect(Scim.bool('maybe', false)).toBe(false);
});
