# gov-bb — Monorepo Specification

A modular form component system for Barbados government services. This repository is the root of a TypeScript monorepo that houses multiple applications and shared libraries powering form authoring, submission, content, and AI-assisted experiences.

---

## 1. Repository Layout

```
gov-bb/
├── apps/             # Deployable applications (frontends, APIs, AI services)
├── packages/         # Shared, workspace-internal libraries (@govtech-bb/*)
├── docs/             # ADRs, plans, testing strategy, AI guardrails
├── scripts/          # SQL seeders and generator scripts
├── sql/              # Additional SQL assets
├── .github/          # CI/CD workflows
├── .husky/           # Git hooks (pre-commit, pre-push)
├── docker-compose.yml
├── docker-compose.dev.yml
├── amplify.yml
├── nx.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── package.json
```

The workspace is declared in `pnpm-workspace.yaml` with the globs `apps/*` and `packages/*`.

---

## 2. Languages & Runtime

- **Primary language:** TypeScript (v5.7.x) across every app and package.
- **Runtime:** Node.js **24** (`engines` `24.x`, `.nvmrc`; CI and the Docker images use Node 24).
- **Module style:** Strict TypeScript with ES2022 target and TypeScript project references.
- **Path aliases** (`tsconfig.base.json`): `@govtech-bb/form-types`, `@govtech-bb/form-conditions`, `@govtech-bb/form-validation`, `@govtech-bb/registry`, `@govtech-bb/database`, plus app-local aliases like `@forms/*`.

---

## 3. Build Tools & Monorepo Orchestration

| Concern | Tool |
|---|---|
| Package manager | **pnpm v11.6.0** (enforced via `packageManager` in `package.json`) |
| Workspace layout | **pnpm workspaces** |
| Task orchestration & caching | **Nx v22.6.5** |
| Type checking | TypeScript project references (`tsc -b`) |
| Testing | **Vitest 4** is the standard runner across the monorepo (Jest has been removed) |
| Linting | **oxlint** (`.oxlintrc.json`, nested configs in `apps/forms` and `apps/landing`) |
| Formatting | **oxfmt** (`.oxfmtrc.json`) — double quotes, trailing commas, semicolons, 80-column width, 2-space tabs; landing and analytics drop semicolons and use single quotes |
| Secret scanning | **gitleaks** (optional pre-commit) |
| Git hooks | **Husky** + **lint-staged** |

### Nx configuration

- `nx.json` sets the default base branch to `main`.
- Targets are inferred from each project's package.json scripts; `nx.json` `targetDefaults` set caching, inputs, outputs and `dependsOn` for `build`, `test`, `test:types` and `test:oxlint`.
- Builds depend on `^build` (upstream-first), except the Vite apps, which bundle workspace packages from source (`dependsOn: []`).
- Each app/package's `project.json` holds only Nx metadata (env inputs, overrides) and the `@nx/js:tsc` / `@nx/js:node` executors.

### Key root scripts (from `package.json`)

- `pnpm build` → `nx affected -t build`; `pnpm build:all` → `nx run-many -t build`
- `pnpm test:oxlint` → `nx affected -t test:oxlint` (each project's `oxlint` script)
- `pnpm test:all` → `nx run-many -t test`
- `pnpm test:types` → `nx affected -t test:types`
- `pnpm test:pr` / `pnpm test:ci` → oxlint, types, tests and build (affected / all) plus the format check
- `pnpm format` / `pnpm test:format`
- `pnpm dev:<app>` → `nx dev <app>` (e.g. `dev:forms`, `dev:api`, `dev:landing`)
- TypeORM migration commands (`migration:create`, `migration:generate`, `migration:run`, `migration:revert`, `migration:show`) driven from `apps/api/typeorm.config.ts`.

---

## 4. Apps (`apps/`)

Each app is an independently deployable TypeScript project with its own `project.json` (Nx) and, where applicable, a `Dockerfile`. Apps consume the shared `@govtech-bb/*` packages via the `workspace:*` protocol.

Current apps (see each app's own README/SPEC for detail):

| App | Role | Stack | Port |
|---|---|---|---|
| `api` | Form definitions, submissions, processor dispatch (email/payment/spreadsheet) | NestJS + TypeORM | 3001 |
| `forms` | Public multi-step forms SPA | Vite + TanStack Router/Form | 3000 (Docker host 4200) |
| `landing` | Public service-discovery site | TanStack Start + Nitro (SSR) | 3000 |

Shared app conventions:
- TypeScript everywhere, with each app pinning its own `tsconfig.json` that extends `tsconfig.base.json`.
- React-based frontends use **Vite**, the **TanStack** ecosystem (Router/Query/Start), and **Tailwind CSS**.
- Backends use **NestJS** with **TypeORM** against PostgreSQL.
- Most apps ship a `Dockerfile` for containerized deployment.

---

## 5. Packages (`packages/`)

All packages are **workspace-internal** (`"private": true`), namespaced under `@govtech-bb/*`, and built with Nx's `@nx/js:tsc` executor into `dist/packages/<name>`. Cross-package dependencies use the `workspace:*` protocol.

| Package | Role |
|---|---|
| `@govtech-bb/form-types` | Foundational TypeScript + Zod definitions for the form domain |
| `@govtech-bb/form-conditions` | Conditional rendering & logic primitives for forms |
| `@govtech-bb/form-validation` | Field validation rules and runtime checks |
| `@govtech-bb/registry` | Component/form registry with runtime type information |
| `@govtech-bb/expressions` | JSON Logic + Luxon-based expression evaluation engine |
| `@govtech-bb/database` | TypeORM-backed persistence layer |
| `@govtech-bb/content` | Browser-safe Markdown/YAML content loading with Zod schema validation |
| `@govtech-bb/analytics` | Shared Umami analytics helper (forms, landing) |
| `@govtech-bb/aws-secrets` | Shared AWS Secrets Manager helper |

> `packages/preview-comments` is an empty stub (no `package.json` or source)
> and is a candidate for removal.

Conventions:
- Entry points exposed via `main`/`types` (or `exports`) pointing at `./src/index`.
- Each package owns its own `vitest.config.ts` for unit tests (Vitest 4).
- Linting and formatting are uniform across all packages via shared root config.

---

## 6. Local Development Environment

`docker-compose.yml` defines the full local stack; `docker-compose.dev.yml` overlays bind-mounts for hot reload during development.

Services:
- **postgres** — `pgvector/pgvector:pg16` on port `5432` (PostgreSQL with vector extension).
- **api** — NestJS backend on port `3001`, health-gated on Postgres.
- **forms** — Forms frontend on host port `4200` (container `3000`).
- **landing** — Public landing site on port `3000`.

Environment variables are templated in `.env.docker.example` and cover database credentials, CORS origins and the EzPay payment integration.

---

## 7. Database & Migrations

- **PostgreSQL** is the system of record.
- **TypeORM** is the ORM, configured from `apps/api/typeorm.config.ts`.
- Migrations live under `apps/api/src/database/migrations/` and are managed via the root `pnpm migration:*` scripts.
- `DB_SYNCHRONIZE=true` is permitted **only** in development — never in production.

---

## 8. AI Integration

The **RAG chat assistant** lives in [govtech-bb/govbb-chatbot](https://github.com/govtech-bb/govbb-chatbot) and deploys independently. It still consumes this repo's landing content and forms API.

---

## 9. CI / CD

### GitHub Actions (`.github/workflows/`)

- `ci.yml` — Build + test on PRs targeting `sandbox`/`dev` (no deploys).
- `pr-preview.yml` — Spins up an Amplify preview per PR; guards against dotted branch names.
- `forms-smoke.yml` — Reusable workflow that drives real form submissions against a deployed environment.
- `deploy-sandbox.yml` — Sandbox deployment; runs the live forms smoke jobs post-deploy.
- `deploy-prod.yml` — Production deployment.
- `zizmor.yml` — GitHub Actions security analysis.
- `assign-author-to-issues.yml`, `project-automation.yml` — repo/project automation.

### Deployment targets

- **Frontend apps (landing, forms)** — AWS Amplify, driven by `amplify.yml`. The build pipeline installs `pnpm@10.30.0`, runs `pnpm install --frozen-lockfile`, then dispatches `pnpm exec nx run` targets per app. Artifacts ship with strict security headers (HSTS, CSP, `X-Frame-Options: DENY`). The Nx cache (`.nx/cache/**`) is cached between builds.
- **API** — Containerized via Docker, deployed to AWS Fargate with images pushed to ECR.

### Git hooks (`.husky/`)

- `pre-commit` — Runs `lint-staged` and (if installed locally) `gitleaks`.
- `pre-push` — Full TypeScript build (`pnpm exec tsc -b --pretty --verbose`).

---

## 10. Documentation (`docs/`)

- `decisions/` — Architecture Decision Records.
- `plans/` — Active feature and initiative plans.
- `summaries/` — Coverage analyses and snapshots.
- `testing/` — Test strategy and coverage policy.
- `superpowers/` — Auxiliary tooling notes.

---

## 11. Notable Conventions

- **Type safety end to end** — Zod schemas + TypeScript types are shared across apps via the `@govtech-bb/*` packages so form structures, validation, and persistence stay aligned.
- **Single source of truth for form schemas** — `form-types` underpins `registry`, `database`, and downstream consumers.
- **Nx-cached pipelines** — `build`, `lint`, and `test` are cached locally and on Amplify; respect `^build` ordering to avoid stale outputs.
- **Workspace protocol everywhere** — inter-package references always use `workspace:*` rather than version pins.
- **Forced lockfile installs** in CI/Amplify (`pnpm install --frozen-lockfile`).
