/**
 * App\Support\Licensing\CommunityLicense (app/Support/Licensing/CommunityLicense.php):
 * the official image, the License settings page a self-hosted install built from
 * source shows, and the features a license adds.
 */
import { can } from '@/server/auth/gate';
import { Feature } from '@/server/enums/Feature';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SelfHostedEntitlements } from '@/server/models/seams';
import { Edition } from '@/server/support/Edition';
import { extensions, type Extensions } from '@/server/support/Extensions/Extensions';
import { SettingsItem } from '@/server/support/Extensions/SettingsItem';

export const CommunityLicense = {
    OFFICIAL_IMAGE: 'ghcr.io/serveroshq/panel',

    register(ext: Extensions): void {
        ext.addSettingsItem(
            new SettingsItem({
                key: 'community-license',
                label: 'License',
                icon: 'key',
                path: '/settings/license',
                group: 'workspace',
                component: 'workspace/settings/CommunityLicense',
                keywords: 'serveros business license key community edition official image domains log storage status page',
                visible: async (workspace: Workspace, user: User | null) => CommunityLicense.shown() && user !== null && (await can(user, 'manageSettings', workspace)) === true,
            }),
        );
    },

    shown(): boolean {
        return Edition.selfHosted() && !extensions().hasSettingsItem('license');
    },

    /** The features SelfHostedEntitlements doesn't give away, as their values. */
    paidFeatures(): string[] {
        return Feature.cases().filter((feature) => !SelfHostedEntitlements.FREE_FEATURES.includes(feature));
    },
};
