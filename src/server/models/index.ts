/**
 * Every model, registered: importing '@/server/models' makes morph types and PHP
 * class names resolvable (Relation::morphMap from AppServiceProvider::boot, and
 * route model binding by PHP class in SubstituteBindings).
 *
 *   import { Workspace, User, modelsByPhpClass } from '@/server/models';
 */
import { morphMap, registerModels, type ModelClass } from '@/server/orm/Model';
import { AccountEvent } from './AccountEvent';
import { Activity } from './Activity';
import { AdminAction } from './AdminAction';
import { AgentFix } from './AgentFix';
import { AgentQueued } from './AgentQueued';
import { AgentTask } from './AgentTask';
import { AppDeployHook } from './AppDeployHook';
import { AppInstall } from './AppInstall';
import { AppElasticNode } from './AppElasticNode';
import { AppLoadBalancer } from './AppLoadBalancer';
import { AppRemote } from './AppRemote';
import { AppScalingEvent } from './AppScalingEvent';
import { Backup } from './Backup';
import { BackupDestination } from './BackupDestination';
import { ChatIdentity } from './ChatIdentity';
import { ChatPost } from './ChatPost';
import { ContainerImage } from './ContainerImage';
import { ContainerRegistry } from './ContainerRegistry';
import { DaemonEnrolment } from './DaemonEnrolment';
import { DaemonJob } from './DaemonJob';
import { DaemonRelease } from './DaemonRelease';
import { DatabaseNotification } from './DatabaseNotification';
import { DeploySource } from './DeploySource';
import { DockerHubApp } from './DockerHubApp';
import { ExternalService } from './ExternalService';
import { ExternalServiceLink } from './ExternalServiceLink';
import { GitHubAppSetting } from './GitHubAppSetting';
import { GitHubInstallation } from './GitHubInstallation';
import { GitLabProjectHook } from './GitLabProjectHook';
import { ImageVulnerability } from './ImageVulnerability';
import { ImpersonationSession } from './ImpersonationSession';
import { ImpersonationView } from './ImpersonationView';
import { Import } from './Import';
import { ImportItem } from './ImportItem';
import { Integration } from './Integration';
import { IntegrationApp } from './IntegrationApp';
import { IntegrationBucket } from './IntegrationBucket';
import { IntegrationDnsRecord } from './IntegrationDnsRecord';
import { IntegrationEvent } from './IntegrationEvent';
import { IntegrationIncident } from './IntegrationIncident';
import { IntegrationOperation } from './IntegrationOperation';
import { IntegrationServer } from './IntegrationServer';
import { LogEntry } from './LogEntry';
import { Machine } from './Machine';
import { MachinePackageUpdate } from './MachinePackageUpdate';
import { MachineMove } from './MachineMove';
import { MachineMoveApp } from './MachineMoveApp';
import { MachineMoveCopy } from './MachineMoveCopy';
import { MachinePolicy } from './MachinePolicy';
import { MachineReadme } from './MachineReadme';
import { MachineSample } from './MachineSample';
import { MachineSshAccess } from './MachineSshAccess';
import { MachineVulnerability } from './MachineVulnerability';
import { MailFailure } from './MailFailure';
import { MaintenanceWindow } from './MaintenanceWindow';
import { McpCallPack } from './McpCallPack';
import { McpOAuthClient } from './McpOAuthClient';
import { McpOAuthCode } from './McpOAuthCode';
import { McpToken } from './McpToken';
import { McpToolCall } from './McpToolCall';
import { Membership } from './Membership';
import { Monitor } from './Monitor';
import { MonitorCheck } from './MonitorCheck';
import { MonitorIncident } from './MonitorIncident';
import { NetbirdPeer } from './NetbirdPeer';
import { PackageRollout } from './PackageRollout';
import { PackageRolloutMachine } from './PackageRolloutMachine';
import { PanelUpdate } from './PanelUpdate';
import { Passkey } from './Passkey';
import { Project } from './Project';
import { ProjectEnvironment } from './ProjectEnvironment';
import { ProjectLink } from './ProjectLink';
import { ProjectMachine } from './ProjectMachine';
import { ProjectNode } from './ProjectNode';
import { RailwayService } from './RailwayService';
import { SavedView } from './SavedView';
import { ScimGroup } from '@/server/scim/Models/ScimGroup';
import { ScimUser } from '@/server/scim/Models/ScimUser';
import { ServiceGroup } from './ServiceGroup';
import { ServiceSample } from './ServiceSample';
import { SlackMessage } from './SlackMessage';
import { SocialAccount } from './SocialAccount';
import { StatusIncident } from './StatusIncident';
import { StatusIncidentUpdate } from './StatusIncidentUpdate';
import { StatusPage } from './StatusPage';
import { StatusSubscriber } from './StatusSubscriber';
import { Tag } from './Tag';
import { TailscaleChange } from './TailscaleChange';
import { TailscaleDevice } from './TailscaleDevice';
import { TelegramBot } from './TelegramBot';
import { ThemeShare } from './ThemeShare';
import { TrafficRollup } from './TrafficRollup';
import { User } from './User';
import { UserNote } from './UserNote';
import { Vulnerability } from './Vulnerability';
import { Workflow } from './Workflow';
import { WorkflowRun } from './WorkflowRun';
import { Workspace } from './Workspace';
import { WorkspaceAiKey } from './WorkspaceAiKey';
import { WorkspaceAiModel } from './WorkspaceAiModel';
import { WorkspaceAiUsage } from './WorkspaceAiUsage';
import { WorkspaceCustomRole } from './WorkspaceCustomRole';
import { WorkspaceDomain } from './WorkspaceDomain';
import { WorkspaceEmailDomain } from './WorkspaceEmailDomain';
import { WorkspaceInvitation } from './WorkspaceInvitation';
import { WorkspaceJoinRequest } from './WorkspaceJoinRequest';
import { WorkspaceLogStore } from './WorkspaceLogStore';
import { WorkspaceScimToken } from '@/server/scim/Models/WorkspaceScimToken';
import { WorkspaceStatusPage } from './WorkspaceStatusPage';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { TrackedSsoSession } from '@/server/sso/models/TrackedSsoSession';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { WorkspaceSsoRoleMapping } from '@/server/sso/models/WorkspaceSsoRoleMapping';

export {
    AccountEvent,
    Activity,
    AdminAction,
    AgentFix,
    AgentQueued,
    AgentTask,
    AppDeployHook,
    AppElasticNode,
    AppInstall,
    AppLoadBalancer,
    AppRemote,
    AppScalingEvent,
    Backup,
    BackupDestination,
    ChatIdentity,
    ChatPost,
    ContainerImage,
    ContainerRegistry,
    DaemonEnrolment,
    DaemonJob,
    DaemonRelease,
    DatabaseNotification,
    DeploySource,
    DockerHubApp,
    ExternalService,
    ExternalServiceLink,
    GitHubAppSetting,
    GitHubInstallation,
    GitLabProjectHook,
    ImageVulnerability,
    ImpersonationSession,
    ImpersonationView,
    Import,
    ImportItem,
    Integration,
    IntegrationApp,
    IntegrationBucket,
    IntegrationDnsRecord,
    IntegrationEvent,
    IntegrationIncident,
    IntegrationOperation,
    IntegrationServer,
    LogEntry,
    Machine,
    MachinePackageUpdate,
    MachineMove,
    MachineMoveApp,
    MachineMoveCopy,
    MachinePolicy,
    MachineReadme,
    MachineSample,
    MachineSshAccess,
    MachineVulnerability,
    MailFailure,
    MaintenanceWindow,
    McpCallPack,
    McpOAuthClient,
    McpOAuthCode,
    McpToken,
    McpToolCall,
    Membership,
    Monitor,
    MonitorCheck,
    MonitorIncident,
    NetbirdPeer,
    PackageRollout,
    PackageRolloutMachine,
    PanelUpdate,
    Passkey,
    Project,
    ProjectEnvironment,
    ProjectLink,
    ProjectMachine,
    ProjectNode,
    RailwayService,
    SavedView,
    ScimGroup,
    ScimUser,
    ServiceGroup,
    ServiceSample,
    SlackMessage,
    SocialAccount,
    StatusIncident,
    StatusIncidentUpdate,
    StatusPage,
    StatusSubscriber,
    Tag,
    TailscaleChange,
    TailscaleDevice,
    TelegramBot,
    ThemeShare,
    TrafficRollup,
    User,
    UserNote,
    Vulnerability,
    Workflow,
    WorkflowRun,
    Workspace,
    WorkspaceAiKey,
    WorkspaceAiModel,
    WorkspaceAiUsage,
    WorkspaceCustomRole,
    WorkspaceDomain,
    WorkspaceEmailDomain,
    WorkspaceInvitation,
    WorkspaceJoinRequest,
    WorkspaceLogStore,
    WorkspaceScimToken,
    WorkspaceStatusPage,
    SsoIdentity,
    TrackedSsoSession,
    WorkspaceSsoConnection,
    WorkspaceSsoRoleMapping,
};

export type { AccountEventAttributes } from './AccountEvent';
export type { ActivityAttributes } from './Activity';
export type { AdminActionAttributes } from './AdminAction';
export type { AgentFixAttributes } from './AgentFix';
export type { AgentQueuedAttributes } from './AgentQueued';
export type { AgentTaskAttributes } from './AgentTask';
export type { AppDeployHookAttributes } from './AppDeployHook';
export type { AppInstallAttributes } from './AppInstall';
export type { AppElasticNodeAttributes } from './AppElasticNode';
export type { AppLoadBalancerAttributes } from './AppLoadBalancer';
export type { AppRemoteAttributes } from './AppRemote';
export type { AppScalingEventAttributes } from './AppScalingEvent';
export type { BackupAttributes } from './Backup';
export type { BackupDestinationAttributes } from './BackupDestination';
export type { ChatIdentityAttributes } from './ChatIdentity';
export type { ChatPostAttributes } from './ChatPost';
export type { ContainerImageAttributes } from './ContainerImage';
export type { ContainerRegistryAttributes } from './ContainerRegistry';
export type { DaemonEnrolmentAttributes } from './DaemonEnrolment';
export type { DaemonJobAttributes } from './DaemonJob';
export type { DaemonReleaseAttributes } from './DaemonRelease';
export type { DatabaseNotificationAttributes } from './DatabaseNotification';
export type { DeploySourceAttributes } from './DeploySource';
export type { DockerHubAppAttributes } from './DockerHubApp';
export type { ExternalServiceAttributes } from './ExternalService';
export type { ExternalServiceLinkAttributes } from './ExternalServiceLink';
export type { GitHubAppSettingAttributes } from './GitHubAppSetting';
export type { GitHubInstallationAttributes } from './GitHubInstallation';
export type { GitLabProjectHookAttributes } from './GitLabProjectHook';
export type { ImageVulnerabilityAttributes } from './ImageVulnerability';
export type { ImpersonationSessionAttributes } from './ImpersonationSession';
export type { ImpersonationViewAttributes } from './ImpersonationView';
export type { ImportAttributes } from './Import';
export type { ImportItemAttributes } from './ImportItem';
export type { IntegrationAttributes } from './Integration';
export type { IntegrationAppAttributes } from './IntegrationApp';
export type { IntegrationBucketAttributes } from './IntegrationBucket';
export type { IntegrationDnsRecordAttributes } from './IntegrationDnsRecord';
export type { IntegrationEventAttributes } from './IntegrationEvent';
export type { IntegrationIncidentAttributes } from './IntegrationIncident';
export type { IntegrationOperationAttributes } from './IntegrationOperation';
export type { IntegrationServerAttributes } from './IntegrationServer';
export type { LogEntryAttributes } from './LogEntry';
export type { MachineAttributes } from './Machine';
export type { MachinePackageUpdateAttributes } from './MachinePackageUpdate';
export type { MachineMoveAttributes } from './MachineMove';
export type { MachineMoveAppAttributes } from './MachineMoveApp';
export type { MachineMoveCopyAttributes } from './MachineMoveCopy';
export type { MachinePolicyAttributes } from './MachinePolicy';
export type { MachineReadmeAttributes } from './MachineReadme';
export type { MachineSampleAttributes } from './MachineSample';
export type { MachineSshAccessAttributes } from './MachineSshAccess';
export type { MachineVulnerabilityAttributes } from './MachineVulnerability';
export type { MailFailureAttributes } from './MailFailure';
export type { MaintenanceWindowAttributes } from './MaintenanceWindow';
export type { McpCallPackAttributes } from './McpCallPack';
export type { McpOAuthClientAttributes } from './McpOAuthClient';
export type { McpOAuthCodeAttributes } from './McpOAuthCode';
export type { McpTokenAttributes } from './McpToken';
export type { McpToolCallAttributes } from './McpToolCall';
export type { MembershipAttributes } from './Membership';
export type { MonitorAttributes } from './Monitor';
export type { MonitorCheckAttributes } from './MonitorCheck';
export type { MonitorIncidentAttributes } from './MonitorIncident';
export type { NetbirdPeerAttributes } from './NetbirdPeer';
export type { PackageRolloutAttributes } from './PackageRollout';
export type { PackageRolloutMachineAttributes } from './PackageRolloutMachine';
export type { PanelUpdateAttributes } from './PanelUpdate';
export type { PasskeyAttributes } from './Passkey';
export type { ProjectAttributes } from './Project';
export type { ProjectEnvironmentAttributes } from './ProjectEnvironment';
export type { ProjectLinkAttributes } from './ProjectLink';
export type { ProjectMachineAttributes } from './ProjectMachine';
export type { ProjectNodeAttributes } from './ProjectNode';
export type { RailwayServiceAttributes } from './RailwayService';
export type { SavedViewAttributes } from './SavedView';
export type { ScimGroupAttributes } from '@/server/scim/Models/ScimGroup';
export type { ScimUserAttributes } from '@/server/scim/Models/ScimUser';
export type { ServiceGroupAttributes } from './ServiceGroup';
export type { ServiceSampleAttributes } from './ServiceSample';
export type { SlackMessageAttributes } from './SlackMessage';
export type { SocialAccountAttributes } from './SocialAccount';
export type { StatusIncidentAttributes } from './StatusIncident';
export type { StatusIncidentUpdateAttributes } from './StatusIncidentUpdate';
export type { StatusPageAttributes } from './StatusPage';
export type { StatusSubscriberAttributes } from './StatusSubscriber';
export type { TagAttributes } from './Tag';
export type { TailscaleChangeAttributes } from './TailscaleChange';
export type { TailscaleDeviceAttributes } from './TailscaleDevice';
export type { TelegramBotAttributes } from './TelegramBot';
export type { ThemeShareAttributes } from './ThemeShare';
export type { TrafficRollupAttributes } from './TrafficRollup';
export type { UserAttributes } from './User';
export type { UserNoteAttributes } from './UserNote';
export type { VulnerabilityAttributes } from './Vulnerability';
export type { WorkflowAttributes } from './Workflow';
export type { WorkflowRunAttributes } from './WorkflowRun';
export type { WorkspaceAttributes } from './Workspace';
export type { WorkspaceAiKeyAttributes } from './WorkspaceAiKey';
export type { WorkspaceAiModelAttributes } from './WorkspaceAiModel';
export type { WorkspaceAiUsageAttributes } from './WorkspaceAiUsage';
export type { WorkspaceCustomRoleAttributes } from './WorkspaceCustomRole';
export type { WorkspaceDomainAttributes } from './WorkspaceDomain';
export type { WorkspaceEmailDomainAttributes } from './WorkspaceEmailDomain';
export type { WorkspaceInvitationAttributes } from './WorkspaceInvitation';
export type { WorkspaceJoinRequestAttributes } from './WorkspaceJoinRequest';
export type { WorkspaceLogStoreAttributes } from './WorkspaceLogStore';
export type { WorkspaceScimTokenAttributes } from '@/server/scim/Models/WorkspaceScimToken';
export type { WorkspaceStatusPageAttributes } from './WorkspaceStatusPage';
export type { DaemonJobThen } from './DaemonJob';
export type { WorkspaceAccess } from './Workspace';
export { normaliseScopes, Scopes } from './McpToken';
export { entitlements, PlanEntitlements, SelfHostedEntitlements, trialCards, noTrialCards, dashboardHostFor, publicStorageUrl, type Entitlements, type TrialCards, type DashboardHostResolver } from './seams';
export { LogicException, InvalidArgumentException, MachineLimitReached } from './exceptions';
export { NotPortedError } from './hooks/notPorted';

/** Every model class, App\Models first, then the vendor models routes and relations use. */
export const allModels: ModelClass[] = [
    AccountEvent,
    Activity,
    AdminAction,
    AgentFix,
    AgentQueued,
    AgentTask,
    AppDeployHook,
    AppElasticNode,
    AppInstall,
    AppLoadBalancer,
    AppRemote,
    AppScalingEvent,
    Backup,
    BackupDestination,
    ChatIdentity,
    ChatPost,
    ContainerImage,
    ContainerRegistry,
    DaemonEnrolment,
    DaemonJob,
    DaemonRelease,
    DatabaseNotification,
    DeploySource,
    DockerHubApp,
    ExternalService,
    ExternalServiceLink,
    GitHubAppSetting,
    GitHubInstallation,
    GitLabProjectHook,
    ImageVulnerability,
    ImpersonationSession,
    ImpersonationView,
    Import,
    ImportItem,
    Integration,
    IntegrationApp,
    IntegrationBucket,
    IntegrationDnsRecord,
    IntegrationEvent,
    IntegrationIncident,
    IntegrationOperation,
    IntegrationServer,
    LogEntry,
    Machine,
    MachinePackageUpdate,
    MachineMove,
    MachineMoveApp,
    MachineMoveCopy,
    MachinePolicy,
    MachineReadme,
    MachineSample,
    MachineSshAccess,
    MachineVulnerability,
    MailFailure,
    MaintenanceWindow,
    McpCallPack,
    McpOAuthClient,
    McpOAuthCode,
    McpToken,
    McpToolCall,
    Membership,
    Monitor,
    MonitorCheck,
    MonitorIncident,
    NetbirdPeer,
    PackageRollout,
    PackageRolloutMachine,
    PanelUpdate,
    Passkey,
    Project,
    ProjectEnvironment,
    ProjectLink,
    ProjectMachine,
    ProjectNode,
    RailwayService,
    SavedView,
    ScimGroup,
    ScimUser,
    ServiceGroup,
    ServiceSample,
    SlackMessage,
    SocialAccount,
    StatusIncident,
    StatusIncidentUpdate,
    StatusPage,
    StatusSubscriber,
    Tag,
    TailscaleChange,
    TailscaleDevice,
    TelegramBot,
    ThemeShare,
    TrafficRollup,
    User,
    UserNote,
    Vulnerability,
    Workflow,
    WorkflowRun,
    Workspace,
    WorkspaceAiKey,
    WorkspaceAiModel,
    WorkspaceAiUsage,
    WorkspaceCustomRole,
    WorkspaceDomain,
    WorkspaceEmailDomain,
    WorkspaceInvitation,
    WorkspaceJoinRequest,
    WorkspaceLogStore,
    WorkspaceScimToken,
    WorkspaceStatusPage,
    SsoIdentity,
    TrackedSsoSession,
    WorkspaceSsoConnection,
    WorkspaceSsoRoleMapping,
];

registerModels(allModels);

/** Relation::morphMap(['machine' => Machine::class, 'project' => Project::class]) (AppServiceProvider.php:87). */
morphMap({ machine: Machine, project: Project });

/** PHP class name ('App\\Models\\Workspace', 'Laravel\\Passkeys\\Passkey') -> model class. */
export const modelsByPhpClass: ReadonlyMap<string, ModelClass> = new Map(allModels.map((cls) => [cls.phpClass, cls]));
