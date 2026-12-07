/**
 * App\Scim\ScimSchemas (app/Scim/ScimSchemas.php): the discovery documents (RFC 7643 §5-7):
 * ServiceProviderConfig, ResourceTypes and Schemas, for the User, Group and Enterprise User
 * attributes ServerOS reads.
 */
import type { Workspace } from '@/server/models/Workspace';
import { Scim } from './Scim';
import type { ScimObject } from './php';

type AttributeOptions = {
    multi?: boolean;
    required?: boolean;
    mutability?: string;
    uniqueness?: string;
    sub?: ScimObject[];
    canonical?: string[];
};

function attribute(name: string, type: string, description: string, options: AttributeOptions = {}): ScimObject {
    const { multi = false, required = false, mutability = 'readWrite', uniqueness = 'none', sub = [], canonical = [] } = options;
    const out: ScimObject = {
        name,
        type,
        multiValued: multi,
        description,
        required,
        caseExact: false,
        mutability,
        returned: 'default',
        uniqueness,
    };
    if (sub.length > 0) out.subAttributes = sub;
    if (canonical.length > 0) out.canonicalValues = canonical;
    if (type === 'reference') out.referenceTypes = ['uri'];

    return out;
}

function multiValued(name: string, description: string, types: string[]): ScimObject {
    return attribute(name, 'complex', description, {
        multi: true,
        sub: [
            attribute('value', 'string', `The ${name} value.`),
            attribute('display', 'string', 'A name for showing.'),
            attribute('type', 'string', 'Its kind.', { canonical: types }),
            attribute('primary', 'boolean', 'Whether it’s the main one.'),
        ],
    });
}

export const ScimSchemas = {
    phpClass: 'App\\Scim\\ScimSchemas',

    serviceProviderConfig(workspace: Workspace): ScimObject {
        return {
            schemas: [Scim.SERVICE_PROVIDER_CONFIG],
            patch: { supported: true },
            bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
            filter: { supported: true, maxResults: Scim.MAX_RESULTS },
            changePassword: { supported: false },
            sort: { supported: false },
            etag: { supported: false },
            authenticationSchemes: [
                {
                    type: 'oauthbearertoken',
                    name: 'Bearer token',
                    description: 'A SCIM token made in the workspace’s Members settings, sent as Authorization: Bearer.',
                    primary: true,
                },
            ],
            meta: {
                resourceType: 'ServiceProviderConfig',
                location: Scim.baseUrl(workspace) + '/ServiceProviderConfig',
            },
        };
    },

    resourceTypes(workspace: Workspace): ScimObject[] {
        return [
            {
                schemas: [Scim.RESOURCE_TYPE],
                id: 'User',
                name: 'User',
                endpoint: '/Users',
                description: 'A person in the workspace',
                schema: Scim.USER,
                schemaExtensions: [{ schema: Scim.ENTERPRISE_USER, required: false }],
                meta: { resourceType: 'ResourceType', location: Scim.baseUrl(workspace) + '/ResourceTypes/User' },
            },
            {
                schemas: [Scim.RESOURCE_TYPE],
                id: 'Group',
                name: 'Group',
                endpoint: '/Groups',
                description: 'A group from the identity provider',
                schema: Scim.GROUP,
                meta: { resourceType: 'ResourceType', location: Scim.baseUrl(workspace) + '/ResourceTypes/Group' },
            },
        ];
    },

    schemas(workspace: Workspace): ScimObject[] {
        const schema = (id: string, name: string, description: string, attributes: ScimObject[]): ScimObject => ({
            schemas: [Scim.SCHEMA],
            id,
            name,
            description,
            attributes,
            meta: { resourceType: 'Schema', location: Scim.baseUrl(workspace) + '/Schemas/' + id },
        });

        return [
            schema(Scim.USER, 'User', 'User Account', [
                attribute('userName', 'string', 'The identity provider’s unique name for the user, usually their email.', { required: true, uniqueness: 'server' }),
                attribute('name', 'complex', 'The user’s name.', {
                    sub: [
                        attribute('formatted', 'string', 'The full name.'),
                        attribute('familyName', 'string', 'The family name.'),
                        attribute('givenName', 'string', 'The given name.'),
                        attribute('middleName', 'string', 'The middle name.'),
                        attribute('honorificPrefix', 'string', 'A title, like Ms.'),
                        attribute('honorificSuffix', 'string', 'A suffix, like III.'),
                    ],
                }),
                attribute('displayName', 'string', 'The name shown for the user.'),
                attribute('nickName', 'string', 'A casual name.'),
                attribute('title', 'string', 'Their job title.'),
                attribute('userType', 'string', 'What kind of user they are.'),
                attribute('preferredLanguage', 'string', 'Their preferred language.'),
                attribute('locale', 'string', 'Their locale.'),
                attribute('timezone', 'string', 'Their time zone.'),
                attribute('active', 'boolean', 'Whether they’re in the workspace. False removes them.'),
                multiValued('emails', 'Email addresses. The primary or work one is the one used.', ['work', 'home', 'other']),
                multiValued('phoneNumbers', 'Phone numbers.', ['work', 'home', 'mobile', 'fax', 'pager', 'other']),
                attribute('groups', 'complex', 'The groups they’re in.', {
                    multi: true,
                    mutability: 'readOnly',
                    sub: [
                        attribute('value', 'string', 'The group’s id.', { mutability: 'readOnly' }),
                        attribute('$ref', 'reference', 'The group’s URL.', { mutability: 'readOnly' }),
                        attribute('display', 'string', 'The group’s name.', { mutability: 'readOnly' }),
                        attribute('type', 'string', 'direct.', { mutability: 'readOnly' }),
                    ],
                }),
            ]),
            schema(Scim.GROUP, 'Group', 'Group', [
                attribute('displayName', 'string', 'The group’s name.', { required: true, uniqueness: 'server' }),
                attribute('members', 'complex', 'The users in the group.', {
                    multi: true,
                    sub: [
                        attribute('value', 'string', 'The user’s id.', { mutability: 'immutable' }),
                        attribute('$ref', 'reference', 'The user’s URL.', { mutability: 'immutable' }),
                        attribute('display', 'string', 'The user’s userName.', { mutability: 'readOnly' }),
                        attribute('type', 'string', 'User.', { mutability: 'immutable' }),
                    ],
                }),
            ]),
            schema(Scim.ENTERPRISE_USER, 'EnterpriseUser', 'Enterprise User', [
                attribute('employeeNumber', 'string', 'Their employee number.'),
                attribute('costCenter', 'string', 'Their cost center.'),
                attribute('organization', 'string', 'Their organization.'),
                attribute('division', 'string', 'Their division.'),
                attribute('department', 'string', 'Their department.'),
                attribute('manager', 'complex', 'Their manager.', {
                    sub: [attribute('value', 'string', 'The manager’s id.'), attribute('displayName', 'string', 'The manager’s name.', { mutability: 'readOnly' })],
                }),
            ]),
        ];
    },
};
