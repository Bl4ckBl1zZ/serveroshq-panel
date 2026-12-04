/**
 * Database\Factories\WorkspaceFactory (database/factories/WorkspaceFactory.php).
 *
 * The owner is created by a UserFactory and, after creating, made a member with
 * the `owner` role (syncWithoutDetaching on members()).
 */
import { Str } from '@/server/laravel/str';
import { now } from '@/server/laravel/clock';
import { BillingInterval } from '@/server/enums/BillingInterval';
import type { Plan } from '@/server/enums/Plan';
import { Workspace } from '@/server/models';
import { Factory, type Attributes } from './Factory';
import { fake, unique } from './faker';
import { UserFactory } from './UserFactory';

export class WorkspaceFactory extends Factory<Workspace> {
    readonly model = Workspace;

    definition(): Attributes {
        const name = unique('company', () => fake().company.name());
        return {
            owner_id: UserFactory.new(),
            name,
            slug: `${Str.limit(Str.slug(name), 24, '')}-${unique('numberBetween:100,999', () => fake().number.int({ min: 100, max: 999 }))}`,
            trial_ends_at: now().addDays(Workspace.TRIAL_DAYS),
            onboarded_at: now(),
        };
    }

    onPlan(plan: Plan, interval: BillingInterval = BillingInterval.Monthly): this {
        return this.state(() => ({ plan, billing_interval: interval, trial_ends_at: null }));
    }

    welcoming(): this {
        return this.state(() => ({ onboarded_at: null }));
    }

    trialExpired(): this {
        return this.state(() => ({ trial_ends_at: now().subDay() }));
    }

    override configure(): this {
        return this.afterCreating(async (workspace) => {
            await workspace.members().syncWithoutDetaching({ [workspace.owner_id]: { role: 'owner' } });
        });
    }
}
