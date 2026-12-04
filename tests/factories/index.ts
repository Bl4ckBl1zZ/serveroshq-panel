/**
 * The ported database/factories, plus `factory(Model)` (Model::factory()).
 *
 *   import { factory, UserFactory } from '@tests/factories';
 *   const user = await UserFactory.new().create();
 *   const machines = await factory(Machine).for(workspace).count(2).create();
 *
 * Unique faker values reset before every test (registered with the harness).
 */
import type { ModelClass } from '@/server/orm/Model';
import { Machine, User, Workspace, WorkspaceInvitation } from '@/server/models';
import { registerHarnessReset } from '../harness/lifecycle';
import type { AnyFactory, Attributes } from './Factory';
import { resetFaker } from './faker';
import { MachineFactory } from './MachineFactory';
import { UserFactory } from './UserFactory';
import { WorkspaceFactory } from './WorkspaceFactory';
import { WorkspaceInvitationFactory } from './WorkspaceInvitationFactory';

export { Factory, Sequence, type AnyFactory, type Attributes, type Many, type State } from './Factory';
export { fake, resetFaker, unique, safeEmail, bothify, sha1, OverflowException } from './faker';
export { MachineFactory, UserFactory, WorkspaceFactory, WorkspaceInvitationFactory };

registerHarnessReset(resetFaker);

const factories = new Map<ModelClass, { new: (attributes?: Attributes) => AnyFactory }>([
    [User as ModelClass, UserFactory as unknown as { new: (attributes?: Attributes) => AnyFactory }],
    [Workspace as ModelClass, WorkspaceFactory as unknown as { new: (attributes?: Attributes) => AnyFactory }],
    [Machine as ModelClass, MachineFactory as unknown as { new: (attributes?: Attributes) => AnyFactory }],
    [WorkspaceInvitation as ModelClass, WorkspaceInvitationFactory as unknown as { new: (attributes?: Attributes) => AnyFactory }],
]);

interface FactoryFor {
    (model: typeof User, attributes?: Attributes): UserFactory;
    (model: typeof Workspace, attributes?: Attributes): WorkspaceFactory;
    (model: typeof Machine, attributes?: Attributes): MachineFactory;
    (model: typeof WorkspaceInvitation, attributes?: Attributes): WorkspaceInvitationFactory;
}

/** Model::factory(): the model's factory (HasFactory). */
export const factory: FactoryFor = ((model: ModelClass, attributes: Attributes = {}): AnyFactory => {
    const f = factories.get(model);
    if (!f) throw new Error(`No factory for [${model.phpClass || model.name}]: only User, Workspace, Machine and WorkspaceInvitation have one (HasFactory).`);
    return f.new(attributes);
}) as unknown as FactoryFor;
