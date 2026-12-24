/**
 * App\Events\MachinesSwapped: a move of a whole machine swapped the hardware two machine
 * rows describe (MachineIdentity): each row now has the other's daemon, address and
 * provider. Listeners run in the transaction that swaps them, so links of their own to the
 * hardware can follow it.
 *
 *   await Event.dispatch(new MachinesSwapped(first, second));
 */
import type { Machine } from '@/server/models/Machine';

export class MachinesSwapped {
    static phpClass = 'App\\Events\\MachinesSwapped';

    constructor(
        readonly first: Machine,
        readonly second: Machine,
    ) {}
}
