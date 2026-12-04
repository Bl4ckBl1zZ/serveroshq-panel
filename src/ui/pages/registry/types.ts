import type React from 'react';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PageLoaders = Record<string, () => Promise<{ default: React.ComponentType<any> }>>;
