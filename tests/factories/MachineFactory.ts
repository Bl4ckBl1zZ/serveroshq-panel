/** Database\Factories\MachineFactory (database/factories/MachineFactory.php). */
import { now } from '@/server/laravel/clock';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { Machine } from '@/server/models';
import { Factory, type Attributes } from './Factory';
import { bothify, fake, unique } from './faker';
import { WorkspaceFactory } from './WorkspaceFactory';

export class MachineFactory extends Factory<Machine> {
    readonly model = Machine;

    definition(): Attributes {
        return {
            workspace_id: WorkspaceFactory.new(),
            name: unique('bothify:web-##', () => bothify('web-##')),
            ip_address: fake().internet.ipv4(),
            provider: fake().helpers.arrayElement(['Hetzner', 'DigitalOcean', 'Vultr', 'Linode']),
            environment: MachineEnvironment.Production,
            services_count: fake().number.int({ min: 1, max: 8 }),
            memory_used_mb: fake().number.int({ min: 512, max: 16384 }),
            cpu_percent: fake().number.int({ min: 5, max: 60 }),
            last_backup_at: now().subMinutes(fake().number.int({ min: 5, max: 120 })),
        };
    }

    busy(): this {
        return this.state(() => ({ cpu_percent: 92 }));
    }

    neverBackedUp(): this {
        return this.state(() => ({ last_backup_at: null }));
    }

    environment(environment: MachineEnvironment): this {
        return this.state(() => ({ environment }));
    }
}
