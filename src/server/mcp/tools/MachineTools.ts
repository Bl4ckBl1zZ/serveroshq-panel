/** App\Mcp\Tools\MachineTools (app/Mcp/Tools/MachineTools.php): machines, their policies, updates, firewall and maintenance. */
import type { ToolGroup } from '../ToolGroup';
import { AddMachine } from './Machine/AddMachine';
import { CheckUpdates } from './Machine/CheckUpdates';
import { ClearMachineData } from './Machine/ClearMachineData';
import { ClosePort } from './Machine/ClosePort';
import { CreateCloudServer } from './Machine/CreateCloudServer';
import { CreateMachineGroup } from './Machine/CreateMachineGroup';
import { CreateMachinePolicy } from './Machine/CreateMachinePolicy';
import { CreatePackageRollout } from './Machine/CreatePackageRollout';
import { DeleteCloudServer } from './Machine/DeleteCloudServer';
import { DeleteMachineGroup } from './Machine/DeleteMachineGroup';
import { EndMaintenance } from './Machine/EndMaintenance';
import { GetCloudAccountOptions } from './Machine/GetCloudAccountOptions';
import { GetCloudServerOperation } from './Machine/GetCloudServerOperation';
import { GetDiskUsage } from './Machine/GetDiskUsage';
import { GetFirewall } from './Machine/GetFirewall';
import { GetMachine } from './Machine/GetMachine';
import { GetMachineConnectionStatus } from './Machine/GetMachineConnectionStatus';
import { GetPackageRollout } from './Machine/GetPackageRollout';
import { GetUpdatesResult } from './Machine/GetUpdatesResult';
import { InstallPackages } from './Machine/InstallPackages';
import { InstallUpdates } from './Machine/InstallUpdates';
import { ListCloudAccounts } from './Machine/ListCloudAccounts';
import { ListMachineGroups } from './Machine/ListMachineGroups';
import { ListMachinePolicies } from './Machine/ListMachinePolicies';
import { ListMachines } from './Machine/ListMachines';
import { ListPackageUpdates } from './Machine/ListPackageUpdates';
import { ListSetupProfiles } from './Machine/ListSetupProfiles';
import { ListVulnerabilities } from './Machine/ListVulnerabilities';
import { OpenPort } from './Machine/OpenPort';
import { RebootMachine } from './Machine/RebootMachine';
import { RemoveMachine } from './Machine/RemoveMachine';
import { RemoveMachineIcon } from './Machine/RemoveMachineIcon';
import { RescanMachine } from './Machine/RescanMachine';
import { SetMachineIcon } from './Machine/SetMachineIcon';
import { StartMaintenance } from './Machine/StartMaintenance';
import { UpdateMachine } from './Machine/UpdateMachine';
import { UpdateMachineGroup } from './Machine/UpdateMachineGroup';
import { UpdateMachinePolicy } from './Machine/UpdateMachinePolicy';

export const MachineTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\MachineTools',
    tools: () => [
        ListMachines,
        GetMachine,
        UpdateMachine,
        SetMachineIcon,
        RemoveMachineIcon,
        ListMachineGroups,
        CreateMachineGroup,
        UpdateMachineGroup,
        DeleteMachineGroup,
        ListMachinePolicies,
        CreateMachinePolicy,
        UpdateMachinePolicy,
        StartMaintenance,
        EndMaintenance,
        RescanMachine,
        CheckUpdates,
        GetUpdatesResult,
        InstallUpdates,
        InstallPackages,
        ListPackageUpdates,
        ListVulnerabilities,
        CreatePackageRollout,
        GetPackageRollout,
        RebootMachine,
        GetDiskUsage,
        GetFirewall,
        OpenPort,
        ClosePort,
        AddMachine,
        GetMachineConnectionStatus,
        ListCloudAccounts,
        GetCloudAccountOptions,
        ListSetupProfiles,
        CreateCloudServer,
        GetCloudServerOperation,
        DeleteCloudServer,
        ClearMachineData,
        RemoveMachine,
    ],
};
