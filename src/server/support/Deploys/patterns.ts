/**
 * Patterns DeployRequest and RepositoryDetector define, kept in a module with no imports so
 * BuildSettings, GitRemote and the detector can share them without an import cycle.
 */
export const DeployRequestPatterns = {
    DOMAIN_PATTERN: '/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,}$/i',
    SERVICE_PATTERN: '/^[a-z][a-z0-9-]*$/',
    COMMIT_PATTERN: '/^[a-fA-F0-9]{40}$/',
    // A Compose file inside the repository: no leading slash, and no part starting with a dot, so never outside it.
    COMPOSE_FILE_PATTERN: '#^[A-Za-z0-9_][A-Za-z0-9._-]*(?:/[A-Za-z0-9_][A-Za-z0-9._-]*)*\\.ya?ml$#',
    // RepositoryDetector::BASE_DIR_PATTERN: a folder inside the repository, plain names only.
    BASE_DIR_PATTERN: '#^(?!.*(?:^|/)\\.{1,2}(?:/|$))[A-Za-z0-9._@+-]+(?:/[A-Za-z0-9._@+-]+){0,15}$#',
} as const;
