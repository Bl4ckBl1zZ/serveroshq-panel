/** App\Enums\MachineEnvironment. */
import { backedEnum, type EnumValue } from './enum';

export const MachineEnvironment = backedEnum('App\\Enums\\MachineEnvironment', {
    Production: 'production',
    Staging: 'staging',
    Development: 'development',
});
export type MachineEnvironment = EnumValue<typeof MachineEnvironment>;
