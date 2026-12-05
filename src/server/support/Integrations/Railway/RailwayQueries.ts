/**
 * Every GraphQL document ServerOS sends to Railway's public API. Each is one named
 * operation, `Railway…`, so a request says what it is in Railway's logs and the test fake
 * routes on the name. Each was checked against the live schema: one with a mistake comes
 * back as a 400, a valid one without a token as a 200 "Not Authorized".
 *
 * In `project → environments → serviceInstances → … → domains` every field is non-null,
 * so one environment the token can't open (`canAccess: false`) nulls the whole answer.
 * RailwayProjects reads `canAccess` first; a project with a restricted environment is read
 * one environment at a time with RailwayEnvironmentDetail instead of RailwayProjectDetail.
 *
 * `latestDeployment` is the newest deployment made, which may have failed or been cancelled
 * while an older one still serves; `activeDeployments` are the ones running now. The
 * service's state comes from both (RailwayStatus.ofService()).
 *
 * The sync of imported services (RailwaySync) adds RailwayServiceMetrics, RailwayUsage,
 * RailwayEstimatedUsage and RailwayBilling. Managing an imported service (RailwayActions)
 * adds RailwayDeployments, the logs, the limits and the mutations after them. Making,
 * giving a domain to and deleting services (RailwayCreate) adds the last ones.
 */

const SERVICE_INSTANCE = `
fragment RailwayServiceInstance on ServiceInstance {
    serviceId
    serviceName
    environmentId
    region
    numReplicas
    source {
        image
        repo
    }
    latestDeployment {
        id
        status
        createdAt
        deploymentStopped
        canRedeploy
        canRollback
    }
    activeDeployments {
        id
        status
        createdAt
        deploymentStopped
    }
    domains {
        serviceDomains {
            domain
        }
        customDomains {
            domain
        }
    }
}`;

/** The workspaces the token reaches. Works for account and workspace tokens; a project token gets "Not Authorized". */
export const RailwayTokenContext = `query RailwayTokenContext {
    apiToken {
        workspaces {
            id
            name
        }
    }
}`;

/** One page of a workspace's projects, with each environment and whether the token can open it. */
export const RailwayProjects = `query RailwayProjects($workspaceId: String!, $after: String) {
    projects(workspaceId: $workspaceId, first: 50, after: $after) {
        edges {
            node {
                id
                name
                environments(first: 50) {
                    edges {
                        node {
                            id
                            name
                            isEphemeral
                            canAccess
                        }
                    }
                    pageInfo {
                        hasNextPage
                    }
                }
            }
        }
        pageInfo {
            hasNextPage
            endCursor
        }
    }
}`;

/** A whole project in one request, only when the token can open every environment in it. */
export const RailwayProjectDetail = `query RailwayProjectDetail($projectId: String!) {
    project(id: $projectId) {
        id
        name
        services(first: 200) {
            edges {
                node {
                    id
                    name
                }
            }
            pageInfo {
                hasNextPage
            }
        }
        environments(first: 50) {
            edges {
                node {
                    id
                    name
                    isEphemeral
                    canAccess
                    serviceInstances(first: 200) {
                        edges {
                            node {
                                ...RailwayServiceInstance
                            }
                        }
                        pageInfo {
                            hasNextPage
                        }
                    }
                }
            }
            pageInfo {
                hasNextPage
            }
        }
    }
}
${SERVICE_INSTANCE}`;

/** One environment, for a project where another environment is restricted. */
export const RailwayEnvironmentDetail = `query RailwayEnvironmentDetail($projectId: String!, $environmentId: String!) {
    environment(id: $environmentId, projectId: $projectId) {
        id
        name
        isEphemeral
        canAccess
        serviceInstances(first: 200) {
            edges {
                node {
                    ...RailwayServiceInstance
                }
            }
            pageInfo {
                hasNextPage
            }
        }
    }
}
${SERVICE_INSTANCE}`;

/** What RailwayServiceMetrics asks for, in Railway's names. */
export const METRIC_MEASUREMENTS = ['CPU_USAGE', 'CPU_LIMIT', 'MEMORY_USAGE_GB', 'MEMORY_LIMIT_GB', 'DISK_USAGE_GB', 'NETWORK_RX_GB', 'NETWORK_TX_GB'] as const;

/** What the usage documents ask for: everything Railway bills a service for. */
export const USAGE_MEASUREMENTS = ['CPU_USAGE', 'MEMORY_USAGE_GB', 'NETWORK_TX_GB', 'DISK_USAGE_GB', 'BACKUP_USAGE_GB'] as const;

/**
 * Every service's samples in one environment, or one service's with `serviceId`. Service ids
 * are the same in every environment of a project, so the environment is always given.
 * `metrics` is non-null: one part that fails nulls the whole answer, so it's one environment a
 * request. With `volumes` the environment's volumes come along (their size and what's used),
 * so the sync learns them without another request.
 */
export const RailwayServiceMetrics = `query RailwayServiceMetrics($projectId: String!, $environmentId: String!, $serviceId: String, $startDate: DateTime!, $endDate: DateTime!, $sampleRateSeconds: Int!, $volumes: Boolean = false) {
    metrics(
        projectId: $projectId
        environmentId: $environmentId
        serviceId: $serviceId
        startDate: $startDate
        endDate: $endDate
        sampleRateSeconds: $sampleRateSeconds
        averagingWindowSeconds: $sampleRateSeconds
        groupBy: [SERVICE_ID]
        measurements: [${METRIC_MEASUREMENTS.join(', ')}]
    ) {
        measurement
        tags {
            serviceId
        }
        values {
            ts
            value
        }
    }
    environment(id: $environmentId, projectId: $projectId) @include(if: $volumes) {
        volumeInstances(first: 50) {
            edges {
                node {
                    serviceId
                    mountPath
                    sizeMB
                    currentSizeMB
                }
            }
        }
    }
}`;

/**
 * A workspace's usage this billing period (no dates is the current one), per project,
 * environment and service: vCPU-minutes, GB-minutes of memory, volume and backups, GB out.
 * Units, not dollars (RailwayCost turns them into dollars). Deleted services count too.
 */
export const RailwayUsage = `query RailwayUsage($workspaceId: String!) {
    usage(
        workspaceId: $workspaceId
        groupBy: [PROJECT_ID, ENVIRONMENT_ID, SERVICE_ID]
        measurements: [${USAGE_MEASUREMENTS.join(', ')}]
        includeDeleted: true
    ) {
        measurement
        value
        tags {
            projectId
            environmentId
            serviceId
        }
    }
}`;

/** What Railway expects each project to have used by the end of the billing period, in the same units as RailwayUsage. */
export const RailwayEstimatedUsage = `query RailwayEstimatedUsage($workspaceId: String!) {
    estimatedUsage(
        workspaceId: $workspaceId
        measurements: [${USAGE_MEASUREMENTS.join(', ')}]
        includeDeleted: true
    ) {
        projectId
        measurement
        estimatedValue
    }
}`;

/** The workspace's bill so far in dollars and its billing period. Billing data: a token that isn't a workspace admin gets "Not Authorized". */
export const RailwayBilling = `query RailwayBilling($workspaceId: String!) {
    workspace(workspaceId: $workspaceId) {
        customer {
            currentUsage
            billingPeriod {
                start
                end
            }
        }
    }
}`;

/**
 * A service's newest deployments in one environment, newest first. `meta` is untyped JSON
 * (commitHash, commitMessage, branch, ... when Railway has them).
 */
export const RailwayDeployments = `query RailwayDeployments($projectId: String!, $environmentId: String!, $serviceId: String!) {
    deployments(first: 10, input: { projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId }) {
        edges {
            node {
                id
                serviceId
                environmentId
                status
                createdAt
                statusUpdatedAt
                canRedeploy
                canRollback
                deploymentStopped
                meta
            }
        }
    }
}`;

/** A deployment's runtime log, the newest `limit` lines. */
export const RailwayDeploymentLogs = `query RailwayDeploymentLogs($deploymentId: String!, $limit: Int!) {
    deploymentLogs(deploymentId: $deploymentId, limit: $limit) {
        timestamp
        message
        severity
    }
}`;

/** A deployment's build log, the newest `limit` lines. */
export const RailwayBuildLogs = `query RailwayBuildLogs($deploymentId: String!, $limit: Int!) {
    buildLogs(deploymentId: $deploymentId, limit: $limit) {
        timestamp
        message
        severity
    }
}`;

/**
 * A service's CPU and memory limits in an environment: what applies (the plan's with any
 * override) and the override alone (null without one). Both are untyped JSON, like
 * `{ containers: { cpu: 8, memoryBytes: 8589934592 } }`.
 */
export const RailwayLimits = `query RailwayLimits($serviceId: String!, $environmentId: String!) {
    serviceInstanceLimits(serviceId: $serviceId, environmentId: $environmentId)
    serviceInstanceLimitOverride(serviceId: $serviceId, environmentId: $environmentId)
}`;

/** Restarts a deployment's container without building again. */
export const RailwayRestartDeployment = `mutation RailwayRestartDeployment($id: String!) {
    deploymentRestart(id: $id)
}`;

/** Deploys the latest deployment's source again, without looking for new commits. */
export const RailwayRedeployService = `mutation RailwayRedeployService($serviceId: String!, $environmentId: String!) {
    serviceInstanceRedeploy(serviceId: $serviceId, environmentId: $environmentId)
}`;

/** Deploys the newest commit (or image) of the service's source. */
export const RailwayDeployLatest = `mutation RailwayDeployLatest($serviceId: String!, $environmentId: String!) {
    serviceInstanceDeploy(serviceId: $serviceId, environmentId: $environmentId, latestCommit: true)
}`;

/** Stops a deployment's container. Its status stays, and `deploymentStopped` turns true. */
export const RailwayStopDeployment = `mutation RailwayStopDeployment($id: String!) {
    deploymentStop(id: $id)
}`;

/** A new deployment from an older one's image and variables. Only when it `canRollback`. */
export const RailwayRollbackDeployment = `mutation RailwayRollbackDeployment($id: String!) {
    deploymentRollback(id: $id)
}`;

/** Cancels a deployment that's queued or building. */
export const RailwayCancelDeployment = `mutation RailwayCancelDeployment($id: String!) {
    deploymentCancel(id: $id)
}`;

/** Sets the CPU (vCPUs) and memory (GB) each replica may use; either can be left out. */
export const RailwaySetLimits = `mutation RailwaySetLimits($input: ServiceInstanceLimitsUpdateInput!) {
    serviceInstanceLimitsUpdate(input: $input)
}`;

/** Sets how many replicas the service runs in the environment. */
export const RailwaySetReplicas = `mutation RailwaySetReplicas($serviceId: String!, $environmentId: String!, $numReplicas: Int!) {
    serviceInstanceUpdate(serviceId: $serviceId, environmentId: $environmentId, input: { numReplicas: $numReplicas })
}`;

/** Makes a project in a workspace, with its first environment (`baseEnvironmentId`). */
export const RailwayProjectCreate = `mutation RailwayProjectCreate($input: ProjectCreateInput!) {
    projectCreate(input: $input) {
        id
        name
        workspaceId
        baseEnvironmentId
        environments(first: 10) {
            edges {
                node {
                    id
                    name
                }
            }
        }
    }
}`;

/**
 * Makes a service in a project. With an environment and a source (an image, or a GitHub
 * repository Railway's GitHub app can see), Railway deploys it there. Without a branch,
 * Railway picks the repository's own.
 */
export const RailwayServiceCreate = `mutation RailwayServiceCreate($input: ServiceCreateInput!) {
    serviceCreate(input: $input) {
        id
        name
        projectId
    }
}`;

/** A template by its code (postgres, redis, mysql, mongo), with the config templateDeployV2 takes back. */
export const RailwayTemplate = `query RailwayTemplate($code: String!) {
    template(code: $code) {
        id
        code
        name
        serializedConfig
    }
}`;

/** Deploys a template into an environment. A workflow makes its services, so they show shortly after, not in the answer. */
export const RailwayTemplateDeploy = `mutation RailwayTemplateDeploy($input: TemplateDeployV2Input!) {
    templateDeployV2(input: $input) {
        projectId
        workflowId
    }
}`;

/** Gives a service a domain of Railway's own (`….up.railway.app`) in an environment. */
export const RailwayServiceDomainCreate = `mutation RailwayServiceDomainCreate($input: ServiceDomainCreateInput!) {
    serviceDomainCreate(input: $input) {
        id
        domain
        targetPort
    }
}`;

/**
 * Deletes a service. Railway's docs say only "Deletes a service", so whether `environmentId`
 * keeps the other environments' copies is unverified: RailwayCreate.delete() only sends it for
 * a service in one environment. Only a workspace admin's token may.
 */
export const RailwayServiceDelete = `mutation RailwayServiceDelete($id: String!, $environmentId: String) {
    serviceDelete(id: $id, environmentId: $environmentId)
}`;

/** The operation's name, like RailwayProjects, or null when the document has none. */
export function operationName(document: string): string | null {
    return /^\s*(?:query|mutation|subscription)\s+([A-Za-z_][A-Za-z0-9_]*)/m.exec(stripComments(document))?.[1] ?? null;
}

/** Whether the document's operation only reads, which Railway says is safe to send again. */
export function readsOnly(document: string): boolean {
    return /^(?:query\b|\{)/.test(stripComments(document).trimStart());
}

function stripComments(document: string): string {
    return document.replace(/#[^\n]*/g, '');
}
