# Pluto

Pluto is an internal admin dashboard for provisioning and managing deployments
of an application across [Vercel](https://vercel.com). From a single UI it can
create new "instances" of a managed app, configure their environment, attach
custom domains, store assets in S3, manage GitHub Actions secrets, and trigger
redeploys.

> Pluto orchestrates **another** repository (the "managed instance" repo). Which
> repository it deploys is fully configurable via environment variables — see
> [Configuration](#configuration).

## Features

- 🔐 **Authentication** with Google via [Auth.js / NextAuth](https://authjs.dev).
- 🚀 **Instance provisioning** — create a Vercel project from the managed repo,
  seed its environment variables, link a custom domain, copy shared team env
  vars, write a per-instance GitHub Actions secret, run migration/seed
  workflows, and ship the first deployment.
- ✏️ **Instance management** — update environment variables and redeploy.
- 🖼️ **Favicon management** — upload/replace per-instance favicons stored in S3.
- 🧭 **Home menu** (`/`) — after signing in, a menu with every section
  (Guardia virtual, Calendario, Instancias) and what is happening in each. The
  top bar keeps the same sections and the Pluto logo goes back home. New
  sections are added in `src/components/nav/sections.ts`.
- 🏷️ **Instance color and test flag** — every instance is shown in its own
  `NEXT_PUBLIC_HUE` (the same color as its card border), read from Vercel with
  the agenda. A "De prueba" switch in `/instancias` keeps an instance out of
  every total and hidden unless the "Pruebas" switch is on. Stored in Pluto's
  database; no redeploy needed.
- 🗓️ **Calendario** (`/calendario`) — every night of every tenant of every
  instance, by month or weekend, read live from each instance's agenda, with
  tickets, attendance and money. One pill per tenant-night.
- 🌙 **Guardia virtual** (`/guardia`) — live board of tonight's nights across
  all instances and tenants: who is inside, the pace of the last 10 minutes,
  a projection with a range against the tenant's previous nights, and the
  alerts and notices of the night ("se frenó la puerta", missing metrics,
  events edited or deployed with the door open, milestones, closing). Each
  night has its own page (`/guardia/noche/…`) with the entry curve, the pace
  compared with previous nights, attendance by event and ticket type, and the
  closing summary. Schedules (see `vercel.json`): the agenda every 5 minutes,
  a control round every 2 minutes (metrics, saved nights, rules) and the
  history of previous nights once a day. Instances only return totals.
- 💬 **Guardia on WhatsApp** — at the end of each control round, only what
  needs attention goes to the team's WhatsApp group through Hermes v2 (never to
  the clients): a "ready or what's missing" 90 minutes before opening, a fixed
  summary paced by the door while it is open (every 10 minutes with 5 or more
  entries in the last 20, every 30 when it is slow, none after an hour with
  fewer than 5), each alert when it opens (then "sigue" every 15 minutes at
  most and "resuelto" when it closes), tickets used twice right away (one
  message per round, only the count) and the closing summary with the link to
  the night. One Hermes guardia per night, so the group hears "Sin novedades"
  if Pluto goes quiet for 40 minutes. Small nights (under 100
  tickets) and test instances send nothing. Off unless `GUARDIA_WHATSAPP` says
  so; `GET /api/guardia/whatsapp/prueba` (with `CRON_SECRET`) sends a test
  message. What was sent is kept in `whatsapp_messages`.

  history of previous nights once a day. Instances only return totals. With
  PostHog configured, the control round also runs a system layer that only
  Pluto sees: door phones without their ticket list, scans that don't upload,
  a lagging scanner, bursts of rejected scans, normal mode at the door, paid
  orders without tickets and invitations that keep failing.
- 🔁 **Credentials webhook** — an HMAC-signed `POST /api/credentials` endpoint to
  configure a project's Mercado Pago credentials by hostname and redeploy.

## Tech stack

- [Next.js 16](https://nextjs.org) (App Router, React 19, React Compiler)
- [tRPC v11](https://trpc.io) + [TanStack Query](https://tanstack.com/query) & [Form](https://tanstack.com/form)
- [Auth.js (NextAuth v5)](https://authjs.dev)
- [Tailwind CSS v4](https://tailwindcss.com) + [shadcn/ui](https://ui.shadcn.com) (Radix UI)
- [Vercel SDK](https://github.com/vercel/sdk) + REST, [Octokit](https://github.com/octokit/rest.js), [AWS SDK for S3](https://aws.amazon.com/sdk-for-javascript/)
- [libsodium](https://doc.libsodium.org) (sealed boxes for GitHub secrets), [zod](https://zod.dev), [ky](https://github.com/sindresorhus/ky)

## Prerequisites

- [Node.js](https://nodejs.org) 20+
- [pnpm](https://pnpm.io)
- Accounts/credentials for: a Google OAuth app, a Vercel team token, an AWS IAM
  user with access to the favicon bucket, and a GitHub token for the managed repo.

## Getting started

```bash
# 1. Install dependencies
pnpm install

# 2. Configure environment
cp .env.example .env
# …then fill in every value in .env

# 3. Run the dev server
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000).

## Configuration

All configuration is provided through environment variables. Copy
[`.env.example`](.env.example) to `.env` and fill in every value — the file
documents what each variable is for. At a glance:

| Variable | Purpose |
| --- | --- |
| `AUTH_SECRET` | Session signing secret (`npx auth secret`). |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | Google OAuth client credentials. |
| `VERCEL_BEARER_TOKEN` / `VERCEL_TEAM_ID` | Vercel API token and target team. |
| `NEXT_PUBLIC_S3_BUCKET_URL` | Base URL of the S3 bucket (the image hostname and bucket name are derived from it). |
| `AWS_REGION` / `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | AWS S3 credentials. |
| `GITHUB_TOKEN` | Token to manage the managed repo's secrets/workflows. |
| `GITHUB_REPO_OWNER` / `GITHUB_REPO_NAME` / `GITHUB_REPO_ID` | The repository Pluto deploys instances from. |
| `CREDENTIALS_SIGNING_SECRET` | HMAC secret for the `/api/credentials` webhook and the signed requests to the instances. |
| `PLUTO_ALLOWED_EMAILS` | Who can sign in: emails or `@domains`, comma separated. Empty means nobody. |
| `PLUTO_DATABASE_URL` | Pluto's own Postgres for the guardia (agenda and sync runs). |
| `CRON_SECRET` | Secret Vercel sends to the guardia schedules. |
| `GUARDIA_WHATSAPP` | `off` (default), `test` (test group) or `on` (guardia group, production only). |
| `HERMES_URL` / `HERMES_AUDIENCE` | Hermes v2 base URL; the OIDC audience defaults to its origin. |

| `POSTHOG_PERSONAL_API_KEY` / `POSTHOG_PROJECT_ID` | Optional. PostHog personal API key with the "Query Read" scope, and the project it reads, for the guardia's system layer. Without them that layer is off. |
| `POSTHOG_API_HOST` | Optional. PostHog's API host; defaults to `https://us.posthog.com`. |

## Available scripts

| Script | Description |
| --- | --- |
| `pnpm dev` | Start the development server. |
| `pnpm build` | Production build. |
| `pnpm start` | Run the production build. |
| `pnpm lint` | Run ESLint. |
| `pnpm test` | Unit tests of the guardia (nights, projection, rules, colors). |
| `pnpm db:generate` | Generate a migration from `src/server/db/schema.ts` into `./drizzle`. |
| `pnpm db:migrate` | Apply the migrations to `PLUTO_DATABASE_URL`. |

## Project structure

```
src/
├── app/              # Next.js App Router (pages, server actions, API routes)
│   └── api/
│       ├── auth/        # NextAuth handler
│       ├── credentials/ # HMAC-signed credentials webhook
│       └── trpc/        # tRPC HTTP handler
├── components/       # UI (shadcn/ui) and feature components
├── lib/              # Shared utilities
└── server/           # tRPC routers, services, auth, config & security
    ├── config.ts        # Managed-repo configuration (from env)
    ├── routers/         # tRPC routers (vercel, aws, app)
    ├── security/        # Signed-request (HMAC) verification
    └── services/        # Vercel / S3 / GitHub / calendar clients
```

## Deployment

Pluto is a standard Next.js app and deploys to Vercel (or any Node host) out of
the box. Configure all variables from [`.env.example`](.env.example) in your
hosting provider's environment settings before deploying.

Before deploying a change to `src/server/db/schema.ts`, apply its migration with
`pnpm db:migrate` (with `PLUTO_DATABASE_URL` pointing at the production
database). The schedules in [`vercel.json`](vercel.json) (`guardia-agenda`,
`guardia-vuelta`, `guardia-historial`) run only in production.

`guardia-agenda` asks every instance for its events every 2 hours, not more
often: each read wakes the database of every instance, and a database that is
read every few minutes never goes to sleep. Use "Leer agenda" on the guardia
board to read it on demand. If you change the schedule, change
`AGENDA_EVERY_MINUTES` in `src/lib/guardia-rules.ts` with it: the "agenda
vieja" alert is derived from it.

To try the guardia locally against fake instances, set
`PLUTO_CALENDAR_INSTANCE_URLS` to their base URLs: Pluto then uses those
instead of the Vercel projects.

## Security

- Never commit `.env`. Only `.env.example` (with empty values) is tracked.
- Use least-privilege credentials: scope the AWS IAM user to the favicon bucket
  and prefer a fine-grained GitHub token limited to the managed repository.
- Set a strong, random `CREDENTIALS_SIGNING_SECRET`.
- Keep `PLUTO_ALLOWED_EMAILS` short: anyone on it can create and delete
  instances. Removing someone ends their session on their next request.
- A login lasts 12 hours from sign-in (`session.maxAge` in
  `src/server/auth.ts`), enough for a full guardia night.
- The guardia database must never hold buyers' personal data or per-tenant
  notes in the repository: instances only return totals.
