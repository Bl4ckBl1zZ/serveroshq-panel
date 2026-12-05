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
