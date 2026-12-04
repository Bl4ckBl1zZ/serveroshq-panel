/** App\Mcp\Tools\DeployTools: deploying apps and templates, their versions, settings, domains and traffic. */
import type { ToolGroup } from '../ToolGroup';
import { ChangeSiteLogging } from './Deploy/ChangeSiteLogging';
import { CheckDomain } from './Deploy/CheckDomain';
import { DeployFromGit } from './Deploy/DeployFromGit';
import { DeployNewVersion } from './Deploy/DeployNewVersion';
import { DeployTemplate } from './Deploy/DeployTemplate';
import { DetectRepository } from './Deploy/DetectRepository';
import { GetApp } from './Deploy/GetApp';
import { GetConnection } from './Deploy/GetConnection';
import { GetSiteTraffic } from './Deploy/GetSiteTraffic';
import { ListDeploys } from './Deploy/ListDeploys';
import { ListSiteTraffic } from './Deploy/ListSiteTraffic';
import { ListTemplates } from './Deploy/ListTemplates';
import { RedeployApp } from './Deploy/RedeployApp';
import { RollbackApp } from './Deploy/RollbackApp';
import { SetAppDomain } from './Deploy/SetAppDomain';
import { UpdateAppSettings } from './Deploy/UpdateAppSettings';
import { UpdateSiteSettings } from './Deploy/UpdateSiteSettings';

export const DeployTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\DeployTools',
    tools: () => [
        ListTemplates,
        DetectRepository,
        DeployTemplate,
        DeployFromGit,
        ListDeploys,
        GetApp,
        GetConnection,
        ChangeSiteLogging,
        GetSiteTraffic,
        ListSiteTraffic,
        DeployNewVersion,
        RedeployApp,
        RollbackApp,
        SetAppDomain,
        UpdateAppSettings,
        UpdateSiteSettings,
        CheckDomain,
    ],
};
