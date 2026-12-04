import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const config = [
    ...nextVitals,
    ...nextTs,
    {
        // One copy of the server code per process: Next's entries reach src/server only through
        // src/serverRuntime.ts (see src/server/runtime.ts). Types are fine.
        files: ['src/app/**', 'src/ui/**', 'src/*.ts', 'src/*.tsx'],
        rules: {
            '@typescript-eslint/no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            regex: '^(@/server|(\\.\\.?/)+server)(/|$)',
                            allowTypeImports: true,
                            message: 'Load server code with `await server()` from @/serverRuntime (a value import bundles a second copy).',
                        },
                    ],
                },
            ],
        },
    },
    {
        ignores: ['port/oracle/.cache/**', '.server/**', '.next/**', '.next-*/**', 'node_modules/**', 'next-env.d.ts', 'storage/**', 'src/ui/lib/routes.generated.ts', 'src/server/http/routes.generated.ts', 'src/ui/routes/**', 'e2e/.results/**', 'playwright-report/**', 'test-results/**'],
    },
    {
        rules: {
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
            // Laravel-shaped code uses `any` at a few deliberate seams (casts, PHP values); keep it visible, not fatal.
            '@typescript-eslint/no-explicit-any': 'warn',
        },
    },
];

export default config;
