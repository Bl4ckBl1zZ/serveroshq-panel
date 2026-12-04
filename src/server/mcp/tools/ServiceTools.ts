/** App\Mcp\Tools\ServiceTools: services, their jobs and their groups. */
import type { ToolGroup } from '../ToolGroup';
import { AdoptService } from './Service/AdoptService';
import { CancelJob } from './Service/CancelJob';
import { CloneService } from './Service/CloneService';
import { CreateServiceGroup } from './Service/CreateServiceGroup';
import { DeleteServiceGroup } from './Service/DeleteServiceGroup';
import { DetectServices } from './Service/DetectServices';
import { GetJob } from './Service/GetJob';
import { GetService } from './Service/GetService';
import { GetServiceLogs } from './Service/GetServiceLogs';
import { HideService } from './Service/HideService';
import { ListJobs } from './Service/ListJobs';
import { ListServiceGroups } from './Service/ListServiceGroups';
import { ListServices } from './Service/ListServices';
import { ReloadService } from './Service/ReloadService';
import { RemoveService } from './Service/RemoveService';
import { RemoveServiceGroupIcon } from './Service/RemoveServiceGroupIcon';
import { RemoveServiceIcon } from './Service/RemoveServiceIcon';
import { RenameService } from './Service/RenameService';
import { RepairService } from './Service/RepairService';
import { RestartService } from './Service/RestartService';
import { RetryJob } from './Service/RetryJob';
import { RunCommand } from './Service/RunCommand';
import { SetServiceGroupIcon } from './Service/SetServiceGroupIcon';
import { SetServiceIcon } from './Service/SetServiceIcon';
import { StartService } from './Service/StartService';
import { StopService } from './Service/StopService';
import { UnhideService } from './Service/UnhideService';
import { UpdateServiceGroup } from './Service/UpdateServiceGroup';

export const ServiceTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\ServiceTools',
    tools: () => [
        ListServices,
        GetService,
        StartService,
        RestartService,
        ReloadService,
        StopService,
        AdoptService,
        RemoveService,
        RepairService,
        CloneService,
        GetServiceLogs,
        RunCommand,
        RenameService,
        HideService,
        UnhideService,
        SetServiceIcon,
        RemoveServiceIcon,
        ListServiceGroups,
        CreateServiceGroup,
        UpdateServiceGroup,
        DeleteServiceGroup,
        SetServiceGroupIcon,
        RemoveServiceGroupIcon,
        GetJob,
        ListJobs,
        RetryJob,
        CancelJob,
        DetectServices,
    ],
};
