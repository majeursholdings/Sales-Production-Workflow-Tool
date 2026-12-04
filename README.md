# Majeurs Sales & Production Workflow

The in-house app Majeurs uses to run the furniture business from first quote to final delivery. One system covers sales (quotes and clients), finance (invoices, payments, revenue and expenses), production (job cards, furniture types, machines) and purchasing (inventory, cost requests, suppliers, purchase orders), with access set by each person's role.

It is an internal tool: there's no public sign-up, `robots.ts` blocks indexing, and every page requires a signed-in team member.

---

## Contents

- [How the business flows through the app](#how-the-business-flows-through-the-app)
- [Modules](#modules)
- [Roles and access](#roles-and-access)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Getting started (local development)](#getting-started-local-development)
- [Environment variables](#environment-variables)
- [Database and migrations](#database-and-migrations)
- [Authentication and security](#authentication-and-security)
- [File storage](#file-storage)
- [Email](#email)
- [AI parts agent (custom designs)](#ai-parts-agent-custom-designs)
- [Deploying to production](#deploying-to-production)
- [Project structure](#project-structure)
- [Conventions for contributors](#conventions-for-contributors)
- [Scripts reference](#scripts-reference)
- [Troubleshooting](#troubleshooting)

---

## How the business flows through the app

```
 Furniture types ──► Quote ──► Deposit paid ──► Invoice ──► Balance paid
 (parts + hours       (v1, v2…   (default 70%)                    │
  + overhead          sent by                                     ▼
  + markup)           email or      │                      Finance ledger
                      WhatsApp)     ▼
                               Job card ──► Cutting → Assembly → Upholstery
                                  │         → Finishing → Quality check → Delivery
                                  ▼
                       Parts reserved / picked from inventory
                                  │  shortfall
                                  ▼
                       Purchase order ──► Supplier ──► Stock received
```

1. **Furniture types** are costed templates: parts (from inventory), production hours, other costs, and a markup category. The selling price is derived from these, so prices follow cost changes.
2. **Quotes** are built in three steps (client → items → review), priced in naira or US dollars, include VAT and a deposit percentage, and are numbered `MAJ-QT-YYYYMMDD-NNNN`. Edits produce new versions with a change log. Quotes go to the client by email (with PDF) or by a pre-filled WhatsApp link.
3. **Custom pieces** that aren't a furniture type go through the **AI parts agent**, which drafts a parts list from photos and a description. Parts the agent isn't sure of, or that aren't in stock, become a **cost request** for Procurement to price.
4. When the client pays the deposit, the quote becomes **Deposit paid**, an **invoice** is created, and a **job card** can be started.
5. **Job cards** move through six fixed steps. The production team logs time (with machine hours), records redos, and picks reserved parts. A job card can't be closed until the invoice is paid.
6. Shortfalls in stock feed **purchase orders**. Orders over the approval limit need the MD or GM's approval, and receiving them updates stock.
7. Payments and expenses land in the **finance ledger** (Revenue & expenses), with period comparisons, category breakdowns and a VAT summary.

The business runs on Lagos time (`Africa/Lagos`). The server clock is UTC, so server code uses the helpers in [lib/lagosTime.ts](lib/lagosTime.ts) for "today" and dates.

---

## Modules

| Group              | Module                           | Route                                                                                   | What it does                                                                                                                                            |
| ------------------ | -------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview           | Dashboard                        | `/`                                                                                     | Role-aware activity feed, items needing attention, production status                                                                                    |
| Sales              | Quotes                           | `/quotes`, `/quotes/new`, `/quotes/[quoteId]`                                           | Quote builder, versions, sending, follow-ups, deposits, cancellations                                                                                   |
|                    | Clients                          | `/clients`                                                                              | Individual and trade clients, trade tiers, quote stats                                                                                                  |
| Finance            | Revenue & expenses               | `/finance`                                                                              | Ledger, period charts, expense recording, VAT summary                                                                                                   |
|                    | Invoices                         | `/invoices`, `/invoices/[invoiceId]`                                                    | Invoices from deposits, payment recording (transfer, cash, POS), sending                                                                                |
| Production         | Job cards                        | `/work-orders`, `/work-orders/[jobCardId]`                                              | Steps, assignments, time logs, redos, parts picking, delivery                                                                                           |
|                    | Furniture types                  | `/furniture-types`, `/furniture-types/new`, `/furniture-types/custom-design`            | Costed templates; custom design flow with the AI agent                                                                                                  |
|                    | Machines                         | `/machines`, `/machines/[machineId]`                                                    | Machines, maintenance log, service status                                                                                                               |
| Stock & purchasing | Inventory & parts                | `/inventory`                                                                            | Stock levels, reorder levels, price-list imports, raising orders                                                                                        |
|                    | Cost requests                    | `/cost-requests`                                                                        | Procurement prices parts for custom designs                                                                                                             |
|                    | Suppliers                        | `/suppliers`, `/suppliers/[supplierId]`                                                 | Suppliers, materials, ratings, comparisons, imports                                                                                                     |
|                    | Purchase orders                  | `/purchase-orders`, `/purchase-orders/new`                                              | Drafting, approval, sending (PDF), receiving                                                                                                            |
| Admin              | Pricing & margins                | `/pricing`                                                                              | Markup categories and ceilings, pricing rules                                                                                                           |
|                    | Cost rates                       | `/cost-rates`, `/cost-rates/other`                                                      | Overheads (rent, power, staff) and other cost items                                                                                                     |
|                    | Staff                            | `/staff`                                                                                | Payroll staff, monthly cost, link to app accounts                                                                                                       |
|                    | Team & access                    | `/team`                                                                                 | Invite, edit, deactivate and unlock accounts; role permission matrix                                                                                    |
|                    | AI agent                         | `/ai-agent`                                                                             | Agent run history, performance, assets, requests for more runs                                                                                          |
| Settings           | Profile, security, notifications | `/settings`, `/settings/security`, `/settings/notifications`                            | Personal settings, two-step sign-in, sessions, trusted browsers                                                                                         |
|                    | Company settings                 | `/settings/company`, `/documents`, `/numbering`, `/tax`, `/trade`, `/sending`, `/agent` | Company details and logo, bank details, document terms, number prefixes, VAT/deposit/validity, dollar rate, trade tiers, sending templates, AI provider |

Every table can be searched, filtered, sorted and exported to CSV, Excel, OpenDocument or PDF.

---

## Roles and access

Roles live in the `public.app_role` enum and in [lib/roles.ts](lib/roles.ts). The MD and GM share one role, `superadmin`. Which of the two someone is comes from their job title and is used only for display.

| Role (shown as)                                        | Access                                                                                                                                   |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Managing Director / General Manager** (`superadmin`) | Everything, including Team & access, AI agent, and changing company settings                                                             |
| **Accounting**                                         | Pricing rules, cost rates, staff payroll, invoices and payments, finance, purchase orders (view), audit logs; company settings read-only |
| **Procurement**                                        | Materials, suppliers, stock receiving, purchase orders, cost requests, adding and editing furniture types                                |
| **Production lead** (`production`)                     | Job cards (create, assign, update), furniture types (add, edit, delete), machines, stock quantities without prices                       |
| **Production team** (`production_team`)                | Only the job cards assigned to them: log time, finish steps, record redos, pick parts. Never sees prices                                 |
| **Sales**, **Customer care**                           | Build and send quotes, manage clients, view furniture types, raise cost requests                                                         |

Access is enforced in three layers:

1. **Routing**: [proxy.ts](proxy.ts) runs on every request and checks `canAccessRoute()` against the person's _live_ role (read from the database, not only the token), redirecting to `/unauthorized`.
2. **Server actions**: each action checks permissions (`hasPermission()`) before doing anything.
3. **Database**: Postgres row-level security (RLS) policies call `private.authorize(permission)`, so even a bug in the app can't read or write data a role shouldn't see.

The full permission list (`APP_PERMISSIONS`) and the per-role grants are in [lib/roles.ts](lib/roles.ts). The human-readable matrix shown on the Team page is built in [lib/rolePermissionMatrix.ts](lib/rolePermissionMatrix.ts). If you change a role's permissions, update both the TypeScript and the matching `role_permissions` rows in a migration.

---

## Tech stack

| Area                    | Choice                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------- |
| Framework               | Next.js 16 (App Router, Server Actions, Cache Components, Turbopack)                    |
| UI                      | React 19, Tailwind CSS 4, `lucide-react` icons, `sonner` toasts                         |
| Forms                   | `react-hook-form` + `zod`                                                               |
| Dates                   | `dayjs` (with the `utc` and `timezone` plugins)                                         |
| Database, auth, storage | Supabase (Postgres 17, Auth with TOTP, Storage) via `@supabase/ssr`                     |
| Email                   | `nodemailer` over SMTP (Google Workspace in production)                                 |
| Documents               | `jspdf` + `jspdf-autotable` (PDFs), `xlsx` (Excel/ODS export and imports)               |
| Images                  | `sharp` (resizing photos before they go to the AI model)                                |
| AI                      | Claude, Gemini, ChatGPT or Qwen, called with plain `fetch` (no SDKs)                    |
| Tooling                 | TypeScript (strict), ESLint 9 (`eslint-config-next`), Prettier with the Tailwind plugin |
| Hosting                 | Vercel (app) + Supabase (backend)                                                       |

> **Next.js 16 note:** this version differs from older Next.js. Middleware is now `proxy.ts`, and caching uses `cacheLife` / `cacheTag` / `updateTag`. Read the guides in `node_modules/next/dist/docs/` before changing framework-level code (see [AGENTS.md](AGENTS.md)).

---

## Architecture

### The browser never talks to Supabase

Supabase keys are **server-only** (no `NEXT_PUBLIC_` prefix). Every database, auth and storage call goes through this app's server: Server Components read data, Server Actions write it, and two route handlers serve files. Session cookies are HttpOnly, so page scripts can't read them.

```
Browser ──► proxy.ts (session + role check on every request)
        ──► Server Components ──► lib/data/*  ──► Supabase (as the signed-in user, RLS applies)
        ──► Server Actions    ──► app/**/actions.ts ──► Supabase (as the user; admin client only where needed)
        ──► /api/storage/*    ──► Supabase Storage (as the user, RLS applies)
```

### Supabase clients ([utils/supabase/](utils/supabase/))

| File                                    | Use                                                                                                                                                       |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.ts` → `createClient()`          | Acts as the signed-in person from their cookies. Use this by default.                                                                                     |
| `server.ts` → `createThrowawayClient()` | No stored session; checks a password or code without replacing the current session.                                                                       |
| `admin.ts` → `createAdminClient()`      | Secret key, bypasses RLS. Only after an explicit authorization check, and never from client code.                                                         |
| `middleware.ts` → `updateSession()`     | Used by `proxy.ts`: refreshes the session, enforces session end times, two-step, lockouts, invites and route access.                                      |
| `env.ts`                                | Reads the keys (throws if called in the browser), and forwards the visitor's IP to Supabase Auth via `Sb-Forwarded-For` so rate limits apply per visitor. |

### Data layer

- [lib/data/](lib/data/) holds the server-side reads for each module (e.g. `lib/data/quotes.ts`).
- `app/(dashboard)/<module>/actions.ts` holds the Server Actions (writes). They return an `ActionResult` ([lib/actionResult.ts](lib/actionResult.ts)).
- The rest of `lib/` holds shared types, pure business logic (pricing, numbering, finance maths), and server-only helpers.
- Slow-changing, shared configuration (company settings, pricing rules, markup categories, cost items, overheads) is cached with `cacheLife` / `cacheTag`. Any action that changes it calls `updateTag()` with the tag from [lib/cacheTags.ts](lib/cacheTags.ts).

### Pages and components

- Route files in `app/(dashboard)/` are thin. They render a page component from [components/pages/](components/pages/), which composes the module's components from `components/<module>/`.
- Every list page has a `loading.tsx` and a skeleton table so it renders instantly while data streams in.
- Shared building blocks: [components/tables/](components/tables/) (data table, toolbar, filters, export), [components/forms/](components/forms/) (inputs, date picker, file input, name and address fields), [components/common/](components/common/) (badges, buttons, cards, drawers, modals), [components/layout/](components/layout/) (sidebar, mobile nav, page wrapper).

---

## Getting started (local development)

### Prerequisites

- **Node.js 20+** and npm
- **Docker** (Docker Desktop or OrbStack), for the local Supabase stack
- **Supabase CLI** (`brew install supabase/tap/supabase`)

### Option A: fully offline (recommended)

Runs the whole backend locally in Docker: Postgres, Auth, Storage, Studio and a mail catcher. Nothing touches production.

```bash
npm install

# Start local Supabase. The first run downloads the images.
npm run db:start

# Apply every migration and load the test users (supabase/seed.sql)
npm run db:reset

# Print the local URLs and keys
npm run db:status
```

Create `.env.offline` (git-ignored) using the values from `db:status`:

```bash
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_PUBLISHABLE_KEY=<"Publishable key" from db:status>
SUPABASE_SECRET_KEY=<"Secret key" from db:status>

APP_URL=http://localhost:3510

# The local mail catcher; open http://127.0.0.1:54324 to read sent emails
SMTP_HOST=127.0.0.1
SMTP_PORT=54325
SMTP_SECURE=false
EMAIL_FROM="Majeurs <no-reply@majeurs.local>"

# Any 32+ random characters, e.g. `openssl rand -base64 32`
AI_KEYS_SECRET=<random string>
```

> The mail catcher's ports are set in the `local_smtp` section of `supabase/config.jsonc` (web UI 54324, SMTP 54325).

Then start the app:

```bash
npm run dev:offline
```

Open http://localhost:3510 and sign in with any seeded test account. The password for all of them is `password123`.

| Email                        | Role                           |
| ---------------------------- | ------------------------------ |
| `md@test.local`              | Superadmin (Managing Director) |
| `gm@test.local`              | Superadmin (General Manager)   |
| `accounting@test.local`      | Accounting                     |
| `procurement@test.local`     | Procurement                    |
| `production@test.local`      | Production lead                |
| `production_team@test.local` | Production team                |
| `sales@test.local`           | Sales                          |
| `customer_care@test.local`   | Customer care                  |

The seed only runs locally on `db reset`. It never runs against production.

Local services:

| Service                       | URL                                                       |
| ----------------------------- | --------------------------------------------------------- |
| App                           | http://localhost:3510                                     |
| Supabase API                  | http://127.0.0.1:54321                                    |
| Supabase Studio (database UI) | http://127.0.0.1:54323                                    |
| Mail catcher                  | http://127.0.0.1:54324                                    |
| Postgres                      | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` |

### Option B: against a hosted Supabase project

Copy the template and fill it in (see [Environment variables](#environment-variables)):

```bash
cp .env.example .env.local
npm install
npm run dev
```

Use a **separate development or staging project**, not production: you'll be writing real data, and sign-in emails will really be sent.

---

## Environment variables

All of these are **server-only**. Never prefix them with `NEXT_PUBLIC_`, and never read them in a client component. The template is [.env.example](.env.example). Every other `.env*` file is git-ignored.

| Variable                                                                                                   | Required          | Purpose                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUPABASE_URL`                                                                                             | Yes               | Supabase project URL                                                                                                                                                         |
| `SUPABASE_PUBLISHABLE_KEY`                                                                                 | Yes               | Publishable key (`sb_publishable_…`)                                                                                                                                         |
| `SUPABASE_SECRET_KEY`                                                                                      | Yes               | Secret key (`sb_secret_…`). Needed for sign-in (lockouts, session lifetime, per-visitor rate limits), invites, user management and session revocation                        |
| `APP_URL`                                                                                                  | Yes in production | Public address of the app, used for links in emails. In production it's never taken from the request                                                                         |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`                                                                    | Yes               | Outgoing mail server. `SMTP_SECURE=true` for TLS from the start (port 465); otherwise STARTTLS                                                                               |
| `SMTP_USER`, `SMTP_PASSWORD`                                                                               | Production        | Mailbox credentials. For Google Workspace, use an App Password, not the account password                                                                                     |
| `EMAIL_FROM`                                                                                               | Yes               | Sender, e.g. `"Majeurs <no-reply@majeursholdings.com>"`. Must be the SMTP mailbox or one of its "Send mail as" aliases                                                       |
| `AI_KEYS_SECRET`                                                                                           | For the AI agent  | 32+ random characters. Encrypts the AI providers' API keys before they're stored. **Keep it stable**: changing it makes saved keys unreadable and they'd need entering again |
| `SUPABASE_S3_ENDPOINT`, `SUPABASE_S3_REGION`, `SUPABASE_S3_ACCESS_KEY_ID`, `SUPABASE_S3_SECRET_ACCESS_KEY` | No                | Only for server-side scripts or CLI tools using the S3 protocol. The app itself doesn't use them                                                                             |

Generate a secret with:

```bash
openssl rand -base64 32
```

---

## Database and migrations

The schema is defined entirely by the SQL migrations in [supabase/migrations/](supabase/migrations/), applied in filename order. Don't change the schema through the Supabase dashboard: write a migration so every environment stays in step.

### Main tables

| Area                | Tables                                                                                                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| People & access     | `profiles`, `user_roles`, `role_permissions`, `pending_invites`, `trusted_devices`, `login_attempts`, `two_step_attempts`, `email_mfa_passes`, `email_sends`, `lockout_reviews`, `audit_logs`                                       |
| Sales               | `clients`, `quotes`, `quote_versions`, `quote_lines`, `quote_activity`                                                                                                                                                              |
| Finance             | `invoices`, `invoice_lines`, `invoice_payments`, `expenses`                                                                                                                                                                         |
| Production          | `job_cards`, `job_card_items`, `job_card_steps`, `job_card_step_machines`, `job_card_assignees`, `job_card_time_entries`, `job_card_time_entry_machines`, `job_card_redos`, `job_card_parts`, `machines`, `machine_maintenance`     |
| Templates & pricing | `furniture_types`, `furniture_type_parts`, `furniture_type_hours`, `furniture_type_extras`, `markup_categories`, `pricing_rules`, `pricing_history`, `cost_items`, `overhead_settings`                                              |
| Stock & purchasing  | `parts`, `suppliers`, `supplier_materials`, `purchase_orders`, `purchase_order_lines`, `purchase_order_receipts`, `cost_requests`, `cost_request_parts`, `cost_request_substitutes`, `cost_request_images`, `cost_request_messages` |
| Staff               | `staff_members`                                                                                                                                                                                                                     |
| Settings            | `company_settings`, `company_settings_changes`                                                                                                                                                                                      |
| AI agent            | `ai_agent_settings`, `ai_provider_keys`, `ai_agent_runs`, `ai_agent_usage`, `ai_agent_run_requests`                                                                                                                                 |
| Notifications       | `notifications`                                                                                                                                                                                                                     |

Many business rules are enforced in the database as well as the app, for example: unique machine serial numbers, unique staff phone and email, a job card can't close until it's paid, purchase-order receipts update stock, and limits on daily AI agent runs. Look in the migrations before assuming a rule only exists in TypeScript.

### Working with migrations

```bash
# Create a new migration file
supabase migration new describe_the_change

# Apply all migrations from scratch locally (and reseed test users)
npm run db:reset

# Push pending migrations to the linked hosted project
supabase link --project-ref <project-ref>
supabase db push
```

Guidelines:

- Enable RLS on every new table and add policies that use `private.authorize('<permission>')`.
- Put security-definer helper functions in the `private` schema and set `search_path = ''`.
- Never trust `raw_user_meta_data` for roles: users can edit it. Roles come from `user_roles` (or admin-only `raw_app_meta_data` at account creation).
- When you add a permission, add it to the `app_permission` enum, `role_permissions`, and `APP_PERMISSIONS` / `ROLE_PERMISSIONS` in [lib/roles.ts](lib/roles.ts).

---

## Authentication and security

There's no public sign-up. Accounts are created by the MD or GM in **Team & access**.

- **Invites**: the person gets an emailed link (valid 48 hours; only a hash of its token is stored) and sets their own password on `/welcome`.
- **Sessions**: "Keep me signed in" lasts 30 days. Otherwise the session ends when the browser closes, and after 12 hours at most (or the company's idle setting). End times are enforced server-side on every request.
- **Live checks**: on every request, `proxy.ts` calls the `session_state()` RPC, so a signed-out, revoked or expired session, or a deactivated or deleted account, stops working straight away. If the check itself fails, access is refused (fails closed).
- **Two-step sign-in**: an authenticator app (TOTP) or emailed 6-digit codes. Company policy can require it for everyone. Browsers can be trusted for 30 days.
- **Wrong passwords**: 3 wrong passwords pause sign-in for that email for 5 minutes; 2 more lock the account and sign it out everywhere until the MD or GM unlocks it. MD and GM accounts are never locked; they pause for 15 minutes instead. After an unlock, the person is asked whether the lockout was them.
- **Step-up checks**: sensitive changes (e.g. AI provider keys) require the password and a fresh two-step code again, even on a trusted browser.
- **Rate limits**: Supabase Auth limits by the visitor's IP (forwarded in `Sb-Forwarded-For`), and the app throttles outgoing emails per address.
- **Headers**: [next.config.ts](next.config.ts) sets HSTS, `X-Frame-Options: DENY`, a restrictive CSP for framing and forms, `nosniff`, a referrer policy and a permissions policy.
- **Redirects**: `?next=` targets are validated by [lib/safeRedirect.ts](lib/safeRedirect.ts) to prevent open redirects.

The relevant code is in [utils/supabase/middleware.ts](utils/supabase/middleware.ts), [lib/sessionPolicy.ts](lib/sessionPolicy.ts), [lib/twoStep.ts](lib/twoStep.ts), [lib/loginLock.ts](lib/loginLock.ts), [lib/trustedDevices.ts](lib/trustedDevices.ts), [lib/stepUp.ts](lib/stepUp.ts) and [lib/invites.ts](lib/invites.ts).

Server-only helpers that take a user id or email are deliberately **not** `"use server"` files, so they can never be called from the browser. Keep it that way.

---

## File storage

Files live in Supabase Storage. The full details, including the S3-compatible endpoint for backups and scripts, are in [docs/storage-s3.md](docs/storage-s3.md).

| Bucket           | Visibility | Limit          | Contents                                                                                                   |
| ---------------- | ---------- | -------------- | ---------------------------------------------------------------------------------------------------------- |
| `company-assets` | Public     | 1 MB           | The logo printed on quotes and invoices                                                                    |
| `project-media`  | Private    | 10 MB per file | Photos in `furniture/`, `parts/`, `machines/`, `job-cards/`, `cost-requests/`, each with its own RLS rules |

- **Upload**: `POST /api/storage/upload` checks the session, the role's permission for the folder, the file's real type (by its leading bytes, so a renamed HTML or SVG file is refused) and its size (up to 6 photos per upload), then uploads as the user so RLS applies.
- **Read**: stored URLs look like `/api/storage/<folder>/<file>`. `GET /api/storage/[...path]` checks the session and downloads as the user, so RLS applies to reads too.

---

## Email

Supabase sends no email. The app sends everything itself through `nodemailer` ([lib/email/mailer.ts](lib/email/mailer.ts)), using templates in [lib/email/templates.ts](lib/email/templates.ts):

- Sign-in codes, invites, unlock links and password resets
- Quotes and invoices to clients
- Purchase orders to suppliers
- Notification emails to team members (each person chooses which ones in Settings → Notifications)

Production uses a Google Workspace mailbox. Its limit is about 2,000 emails a day per mailbox. The sender name, WhatsApp message and email wording for client documents are set in **Settings → Sending**.

---

## AI parts agent (custom designs)

On **Furniture types → Custom design**, a salesperson uploads photos and describes a piece. The agent returns a parts list with quantities, matched against current inventory and stock, plus a labour estimate and the price at the category's markup.

- **Providers**: Claude (Anthropic), Gemini (Google), ChatGPT (OpenAI) or Qwen (Alibaba Cloud). The MD or GM picks the provider and model and enters the API key in **Settings → Custom design agent**. Keys are encrypted with AES-256-GCM using `AI_KEYS_SECRET` ([lib/ai/secretBox.ts](lib/ai/secretBox.ts)) and are only ever decrypted on the server.
- **Calls**: [lib/ai/callModel.ts](lib/ai/callModel.ts) talks to each provider's HTTP API directly. Photos are resized with `sharp` before sending.
- **Routing**: if the agent is at least as confident as the company threshold (default 85%) about every part, the design can go straight to a quote. Otherwise, or when parts are low in stock, a **cost request** goes to Procurement, who can price parts or suggest substitutes.
- **Limits**: each person gets 10 runs a day (Lagos time). The MD or GM can approve 10 more for the day. Superadmins have no limit. Every run is saved in `ai_agent_runs` and shown on the **AI agent** page (history, performance, assets).

---

## Deploying to production

The app is built for **Vercel**, with a hosted **Supabase** project as the backend.

### 1. Supabase project

1. Create a project (Postgres 17).
2. Apply the schema:
    ```bash
    supabase link --project-ref <project-ref>
    supabase db push
    ```
3. **Authentication → Hooks**: enable **Custom Access Token** with `public.custom_access_token_hook`. It adds the `user_role` claim to tokens.
4. **Authentication → Rate Limits**: turn on **Sb-Forwarded-For**, so Auth limits each visitor rather than the app server's IP.
5. **Authentication → Multi-factor**: make sure TOTP enrolment and verification are enabled.
6. Check that the `company-assets` and `project-media` buckets and their policies exist (created by the migrations).

### 2. Vercel project

1. Import the repository. The default Next.js settings work (`npm run build`).
2. Add the environment variables from [Environment variables](#environment-variables) for the Production environment, with `APP_URL` set to the production address.
3. Deploy, then point the domain at it.

### 3. First superadmin

Nobody can sign in until someone has a role. Create the first MD or GM in the Supabase dashboard (**Authentication → Users → Add user**). Then give them the role with SQL:

```sql
insert into public.user_roles (user_id, role)
select id, 'superadmin' from auth.users where email = 'person@majeursholdings.com'
on conflict (user_id) do update set role = excluded.role;

update public.profiles set job_title = 'md'   -- or 'gm'
where email = 'person@majeursholdings.com';
```

They sign in, set up two-step sign-in, complete **Settings → Company** (details, logo, bank details, VAT, deposit, numbering), and invite everyone else from **Team & access**.

### Before each release

```bash
npm run lint
npm run format:check
npm run build
```

Apply new migrations to production (`supabase db push`) **before** deploying code that depends on them.

---

## Project structure

```
sales-production-workflow/
├── app/
│   ├── (auth)/                 # login, forgot-password, verify (two-step), welcome (invite setup)
│   ├── (dashboard)/            # every signed-in page; each module has page.tsx, loading.tsx, actions.ts
│   │   └── (settings)/settings # profile, security, notifications, and company settings pages
│   ├── api/storage/            # authenticated file upload and download
│   ├── auth/                   # email link handlers (confirm, invite)
│   ├── layout.tsx, globals.css, fonts.ts, robots.ts, not-found.tsx
├── components/
│   ├── pages/                  # one component per route, composed from module components
│   ├── tables/                 # shared data table, toolbar, filters, export (CSV/Excel/ODS/PDF)
│   ├── forms/                  # shared inputs, date picker, file input, name and address fields
│   ├── common/                 # badges, buttons, cards, drawers, modals, segmented control
│   ├── layout/                 # sidebar, mobile nav, navigation config per role
│   └── <module>/               # quotes, invoices, jobCards, furniture, inventory, suppliers, …
├── lib/
│   ├── data/                   # server-side reads for each module
│   ├── ai/                     # model calls and key encryption
│   ├── email/                  # mailer and templates
│   ├── address/                # country-aware address formats (formats.json) and schema
│   ├── server/                 # server-only account helpers
│   └── *.ts                    # business logic, types, auth/session/security helpers
├── utils/supabase/             # Supabase clients (server, admin, proxy session)
├── providers/                  # theme provider (light/dark)
├── supabase/
│   ├── config.jsonc            # local Supabase stack configuration
│   ├── migrations/             # the database schema, in order
│   └── seed.sql                # local test users (db reset only)
├── scripts/fetchAddressFormats.mjs
├── docs/storage-s3.md
├── public/                     # logos and fonts
├── proxy.ts                    # runs on every request: session, two-step, role routing
└── next.config.ts              # security headers, Cache Components, Turbopack
```

---

## Conventions for contributors

The full rules are in [GEMINI.md](GEMINI.md) and [AGENTS.md](AGENTS.md). The ones that matter most:

**React**

- **No `useEffect` or `useLayoutEffect`.** Use event handlers, state derived during render, a `key` to reset a component, `useSyncExternalStore`, or a React 19 ref callback that returns a cleanup (see [components/forms/fileInput.tsx](components/forms/fileInput.tsx)). Remove any you find when editing a file.
- Forms use `react-hook-form` with a `zod` schema. Dates use `dayjs`. Toasts use `sonner`. Icons use `lucide-react`. Debounced inputs use `use-debounce`.

**Shared components**

- **Never hand-build a table or input.** Use the barrels in [components/tables/](components/tables/) and [components/forms/](components/forms/).
- Every table ships with a skeleton loading state: a `<Suspense>` fallback plus the route's `loading.tsx`.
- **Names**: never a single "full name" field. Always Title + First name + Surname, using the `nameFields` helper.
- **Addresses**: always the country-aware `addressFields` helper, never free text. Refresh the address formats with `npm run address:formats`.
- **Dates**: always the shared calendar `DatePicker`, never a native date input. Show months in words ("12 Apr 2026", "21 May").
- **Money**: naira by default (`formatNaira` in [lib/currency.ts](lib/currency.ts)); quotes can also be priced in US dollars at the company's dollar rate.

**Security**

- Never import `utils/supabase/admin.ts` or read secrets in client components.
- Every Server Action checks the person's permission before acting, and validates its input with `zod`.
- Uploads go through `/api/storage/upload`, never directly from the browser to storage.

**Formatting**

- Prettier: tabs (width 4), double quotes, trailing commas, 100-character lines, Tailwind classes sorted. Run `npm run format` before committing.

---

## Scripts reference

| Command                           | What it does                                                           |
| --------------------------------- | ---------------------------------------------------------------------- |
| `npm run dev`                     | Start the dev server on http://localhost:3510 using `.env.local`       |
| `npm run dev:offline`             | Start the dev server using `.env.offline` (local Supabase)             |
| `npm run build`                   | Production build                                                       |
| `npm run start`                   | Serve the production build                                             |
| `npm run lint`                    | ESLint                                                                 |
| `npm run format` / `format:check` | Format with Prettier / check formatting                                |
| `npm run db:start` / `db:stop`    | Start or stop the local Supabase stack (Docker)                        |
| `npm run db:reset`                | Rebuild the local database from migrations and seed the test users     |
| `npm run db:status`               | Show local Supabase URLs and keys                                      |
| `npm run address:formats`         | Refresh `lib/address/formats.json` from Google's open address metadata |

There's no automated test suite yet. Before merging, run lint, the format check and a build, then try the change in the app with the relevant role's test account.

---

## Troubleshooting

**"Missing SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY in the server environment"**
The env file wasn't loaded. Use `npm run dev:offline` for `.env.offline`, or check `.env.local` exists for `npm run dev`.

**"Missing SUPABASE_SECRET_KEY…"** when signing in or managing the team
Add the secret key. Sign-in, invites and team management all need it.

**"Sign-in check is unavailable. Try again in a moment." (503)**
`proxy.ts` couldn't reach Supabase to check the session, and refuses access rather than guess. Check Supabase is running (`npm run db:status`) and that the URL and keys are right.

**Signed in but bounced to `/login?error=no_role`**
The account has no row in `user_roles`. Give it a role (see [First superadmin](#3-first-superadmin)) or ask the MD or GM to set one in Team & access.

**Tokens have no `user_role` claim**
The Custom Access Token hook isn't enabled. Locally it's on in `supabase/config.jsonc`; in production enable it under Authentication → Hooks. RLS falls back to `user_roles`, but the hook should be on.

**Emails don't arrive locally**
Open the mail catcher at http://127.0.0.1:54324 and check `SMTP_HOST` / `SMTP_PORT` in `.env.offline` match the local stack.

**Emails rejected by Google in production**
`SMTP_PASSWORD` must be an App Password (the mailbox needs 2-Step Verification on), and `EMAIL_FROM` must be the mailbox itself or one of its "Send mail as" aliases.

**AI agent says keys can't be read**
`AI_KEYS_SECRET` is missing, shorter than 32 characters, or was changed after keys were saved. Set it and enter the provider key again in Settings → Custom design agent.

**Dates look a day off around midnight**
Server code must use [lib/lagosTime.ts](lib/lagosTime.ts) (`lagosToday()`, `lagosNow()`), not a plain `dayjs()`, because the server runs in UTC.
