/** Database\Factories\WorkspaceInvitationFactory (database/factories/WorkspaceInvitationFactory.php). */
import crypto from 'node:crypto';
import { now } from '@/server/laravel/clock';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { WorkspaceInvitation } from '@/server/models';
import { Factory, type Attributes } from './Factory';
import { safeEmail, sha1, unique } from './faker';
import { WorkspaceFactory } from './WorkspaceFactory';

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

export class WorkspaceInvitationFactory extends Factory<WorkspaceInvitation> {
    readonly model = WorkspaceInvitation;

    definition(): Attributes {
        return {
            workspace_id: WorkspaceFactory.new(),
            email: unique('safeEmail', safeEmail),
            role: WorkspaceRole.Member,
            token: sha256(unique('sha1', sha1)),
            expires_at: now().addDays(WorkspaceInvitation.EXPIRES_AFTER_DAYS),
        };
    }

    withToken(plainToken: string): this {
        return this.state(() => ({ token: sha256(plainToken) }));
    }

    expired(): this {
        return this.state(() => ({ expires_at: now().subDay() }));
    }
}
