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
 * The sync of imported services (RailwaySync) adds RailwayServiceMetrics, RailwayUsage,
 * RailwayEstimatedUsage and RailwayBilling.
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
