/** App\Mcp\Tools\ExternalServiceTools: services that don't run on the workspace's machines, and which services use them. New in the port. */
import type { ToolGroup } from "../ToolGroup";
import { CreateExternalService } from "./ExternalService/CreateExternalService";
import { DeleteExternalService } from "./ExternalService/DeleteExternalService";
import { GetExternalService } from "./ExternalService/GetExternalService";
import { LinkExternalService } from "./ExternalService/LinkExternalService";
import { ListExternalServices } from "./ExternalService/ListExternalServices";
import { UnlinkExternalService } from "./ExternalService/UnlinkExternalService";
import { UpdateExternalService } from "./ExternalService/UpdateExternalService";

export const ExternalServiceTools: ToolGroup = {
    phpClass: "App\\Mcp\\Tools\\ExternalServiceTools",
    tools: () => [
        ListExternalServices,
        GetExternalService,
        CreateExternalService,
        UpdateExternalService,
        DeleteExternalService,
        LinkExternalService,
        UnlinkExternalService,
    ],
};
