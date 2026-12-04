# Module state and `instanceof`: the audit

Why it mattered: `next build` used to bundle `src/server` into each entry (the proxy, the page
render, the `/dispatch` route handler), so one Node process held two or three copies of every
server module. Module-level state (registries, boot flags, listener lists) existed once per
copy, and `instanceof` failed on an object made by another copy.

The fix is at the root, so the audit below is about what would break if it regressed:

- `scripts/build-server.mjs` compiles `src/server/runtime.ts` and all it reaches into
  `next/.server/` (one esbuild graph, code splitting, packages external). Next entries load it
  with `await server()` (`src/serverRuntime.ts`); `next build` never sees a value import of
  `src/server` (ESLint `@typescript-eslint/no-restricted-imports` in `src/app`, `src/ui`,
  `src/*.ts`; type imports stay allowed). The esbuild plugin refuses `next/*` imports from
  `src/server`.
- `src/server/context.ts` counts its loads on `Symbol.for('serveros.server.loads')`; when
  `server()` loads the build it sets a strict flag, and a second copy throws as it loads.
- Tests: `tests/Unit/Framework/ServerRuntime.test.ts` (a second copy throws under the strict
  flag; every loader copy hands out one runtime; without a factory it loads `.server/` in
  strict mode), `npm run lint` (the import rule) and
  `e2e/specs/single-server-copy.spec.ts` (after `next build`: no server module in
  `.next/server`, exactly one in `.server/`, and page, Inertia, JSON and 404 navigations work).

## What the audit found (`src/server`, counted with grep)

| | count | safe because |
|---|---|---|
| top-level `let` | 31 in 25 files | one graph: each exists once per process |
| top-level `new Map` / `Set` / `WeakMap` | 30 | same |
| top-level `= []` registries | 5 | same |
| files keeping state on `globalThis` (`Symbol.for`) | 25 | already process-wide; now also the only copy |
| `instanceof` on app classes (not built-ins) | 588 | one class object per process |

Before the fix, the ones that showed up as bugs: the ORM's model registry and boot flags,
the event listener lists, enum-like `Capability` cases compared with `===`, and exception
classes (`IntegrationFailed`, `ValidationException`, `HttpException`) caught with
`instanceof` across the proxy and the route handler. `Model` and `IntegrationFailed` still
answer `instanceof` by PHP class name (harmless now). Nothing else needs a change while the
single graph holds.

Tests (Vitest) import `src/server` directly; `tests/setup.ts` points `server()` at
`@/server/runtime` so the Next entries under test use the same graph.
