# SubmitFleet

One product profile. Coordinated submissions. Proof of what went live.

SubmitFleet is an open-source, self-hostable engine for submitting legitimate products to launch
sites and directories. It keeps one approved product profile, plans a bounded campaign, asks the
owner to approve exactly what will be sent, runs durable workers, and records receipts and verified
listings. The same core serves a CLI, a TUI, an HTTP API, an MCP server and a mobile dashboard.

## Status

Live at https://submitfleet.pwa.pit.world.

- **Accounts:** sign up with a passkey, email + password, or an emailed link. Each account gets its own
  workspace. `submitfleet login` signs the CLI in through the browser (OAuth 2.1 + PKCE).
- **Catalog:** 1026 launch sites, directories and press outlets: the CC0 awesome-submitlist catalog (339,
  204 free to list) plus 224 more from startupsauce's "320+ Places To List Your Business" (name, submit
  URL and domain authority only; pricing unverified) and 463 launch directories probed live (442 on 2026-12-25, 3 more on 2026-12-29, 18 on 2026-12-30)
  (`catalog/launch-directories.json`, the same list the shared site footer links to; pricing checked for 37 of them). awesome-submitlist entries carry price, eligibility,
  audience, link type and traffic.
- **Assisted submissions:** for every destination SubmitFleet prepares each form field from your approved
  product facts, links the submit page and tracks submitted, live (with the listing URL), rejected or skipped.
  Destinations are ranked by fit, and niche or platform-only directories that do not match your product are
  left unchecked.
- **Discovery:** the catalog grows by itself. A daemon (`src/discovery-daemon.ts`, on
  [@profullstack/scraper-daemon](https://github.com/profullstack/scraper-daemon)) reads list pages
  (`catalog/discovery-seeds.json`), the links directories make to each other, and the "Featured on" badges on
  the pages of products a directory lists; `runners/discovery/domains.mjs` feeds it domain rankings in bulk.
  pit.world's crawler hands over directories it meets on the web at large, and the products on nichedb.dev are
  read for the badges they wear. `GET /api/v1/directories` serves the result as public JSON; NicheDB carries it.
  Every known directory is read again, daily while it lists products not seen before, so the crawl runs for good.
  Each candidate costs two page reads (home page, submit page). What reads as a directory is added with a
  guess at whether its form can be filed automatically (`auto_hint`: no CAPTCHA, no Google-only sign-in, a
  listing form) and whether a free listing depends on a badge (`badge_program`). Measured on 660 directories
  the runner had already tried: a blind pick works 9% of the time, a `likely` one about half. The automatic
  runner tries `likely` ones first; its own result, not the guess, is what the catalog calls automatic.
  Live numbers: the public page `/status` (JSON at `GET /api/v1/status`); the daemon's own view at `GET /api/v1/daemon`.
- **Mass submit:** `/submit` takes up to 5,000 directories at once (paste, or a TXT, CSV or OPML file), no account.
  `POST /api/v1/submit` takes the same as JSON or plain text, and the MCP tool is `submitfleet_directories_submit`.
  Every address goes to discovery, which reads a site before it is listed.
- **Automatic submissions:** only where a destination's API permits it and an adapter has been proven
  against it. Today that is **0 of 1026** (`submitfleet coverage report`); the TinyLaunch adapter is
  contract-tested but has not made a live submission yet.

## What the engine enforces

- **The release gate.** A destination counts only if it is a launch site or directory, verified free
  with fresh evidence, permission-reviewed, unattended (not assisted, not always-captcha), has an
  installed adapter with contract tests, owner-authorized live-submission evidence, reconciliation
  (or a documented limitation), healthy status and an accepted quality review. Counts are of
  independent listing groups, so aliases, mirrors and language paths never multiply coverage.
  Imports from public lists are discovery input only and can never enable execution.
- **Strict campaigns.** `--min-executable-destinations` defaults to 100. A campaign with fewer
  executable targets returns `coverage_insufficient` with the real count and every blocker, and
  cannot be approved or run. The owner may plan a smaller campaign explicitly; the engine gate is
  unchanged.
- **Approvals bound to scope.** The owner approves a hash of the exact targets, accounts, payloads,
  product facts, dates and spend limits. Any material change invalidates it. Agents (and the MCP
  server) can request approval but there is no agent path to grant it; the CLI only approves from
  an interactive terminal.
- **Free only by default.** Listing spend is fixed at $0. Paid, conditional-free and
  backlink-required routes are excluded. An adapter that meets an unexpected payment stops for a
  human.
- **Durable, honest execution.** Intents are persisted before any external write. Workers claim
  atomically with leases and fencing; per-account queue limits and cooldowns are enforced inside the
  claim. A timeout after a possible write is `uncertain` and is reconciled before anything is
  retried. Submitted, scheduled, under review and published are separate states. The event history
  is append-only.
- **Bounded spend.** Operating costs are reserved atomically before dispatch and settled after, so
  parallel workers cannot overspend.
- **Stops.** Global pause, campaign pause, account disconnect and destination disable all stop new
  writes. Cancel stops unsent work and never claims remote deletion.
- **Secrets.** Account credentials are sealed to your workspace key vault (a passphrase only you hold; the server cannot open them) and run only while you have unlocked it. They never appear in model context,
  reports or logs. Workspaces are isolated.
- **Reports.** Original target set, exclusions, receipts, listing URLs, unresolved jobs, effort and
  itemized cost, in Markdown, JSON or CSV. Missing analytics or effort stay unknown, never zero.

## Quick start (self-hosted)

```sh
pnpm install && pnpm build
node dist/cli.js init                 # workspace, secret key, owner API key (shown once)
node dist/cli.js catalog seed
node dist/cli.js coverage report      # exit 3 while below 100
node dist/cli.js products add https://your-product.example --name "Name" --tagline "..." \
  --description "..." --logo logo.png --field tinylaunch.category_id=9
node dist/cli.js products approve PRODUCT_ID
node dist/cli.js vault init                # passphrase + one-time recovery key; credentials are sealed to it
node dist/cli.js accounts connect tinylaunch --email you@example.com
node dist/cli.js campaign plan --product PRODUCT_ID --free-only --min-executable-destinations 100
node dist/cli.js campaign preview CAMPAIGN_ID
node dist/cli.js campaign approve CAMPAIGN_ID
node dist/cli.js campaign run CAMPAIGN_ID
node dist/cli.js worker               # or: serve (API + dashboard + worker)
node dist/cli.js report export CAMPAIGN_ID --format markdown
```

Assets (logos) are read only from `$SUBMITFLEET_HOME/assets`. Run `submitfleet help` for every
command. Exit codes: 0 ok, 1 error, 2 usage, 3 gate not met, 4 jobs waiting for a person.

### Configuration

| Variable | Default |
| --- | --- |
| `SUBMITFLEET_HOME` | `~/.local/share/submitfleet` |
| `SUBMITFLEET_DB_URL` / `SUBMITFLEET_DB_AUTH_TOKEN` | local SQLite file; set a `libsql://` URL for Turso |
| `SUBMITFLEET_SECRET_KEY` | generated key file in `SUBMITFLEET_HOME` (hosted: inject from the vault). Seals webhook signing secrets; it can NOT open account credentials (those are sealed to the workspace key vault and open only while unlocked: `submitfleet vault unlock --ttl 8h`, `worker --unlock`, `serve --unlock`). It still opens legacy v1 account rows once, during the owner's unlock, until `LEGACY_KEY_MIGRATION=off`. |
| `SUBMITFLEET_ASSETS_DIR` | `$SUBMITFLEET_HOME/assets` |
| `PORT`, `HOST` | `8787`, `127.0.0.1` |
| `SUBMITFLEET_ALLOWED_ORIGINS` | none (same-origin only) |
| `SUBMITFLEET_DISCOVERY` | off. `on` runs the discovery daemon inside `serve` |
| `REDIS_URL` | none: the daemon schedules in-process. Set it (the site's own Redis) to schedule on BullMQ |
| `SUBMITFLEET_DISCOVERY_BATCH`, `_CONCURRENCY` | `24` hosts a pass, `6` at once |
| `SUBMITFLEET_DISCOVERY_TOPUP` | on with discovery: the admins' own workspaces get new directories queued (one product scouts, all follow once the form works). `off` to disable |

## Surfaces

- **CLI** `submitfleet ...` and **TUI** `submitfleet tui`
- **HTTP API** under `/api/v1` with bearer API keys (`owner` or `agent` role)
- **MCP**: `submitfleet mcp --stdio` locally, or authenticated Streamable HTTP at `/mcp`. All tools
  use the `submitfleet_` prefix.
- **Dashboard** at `/app`: coverage, portfolio, campaigns (preview, approve, run, pause, cancel),
  human-action queue, accounts, reports with Copy Markdown and downloads.

## Webhooks

A workspace owner subscribes HTTPS endpoints to SubmitFleet events (`@profullstack/webhooks`):
Settings > Webhooks, `/api/v1/webhooks` (owner key or session), `submitfleet webhooks ...` or the
`submitfleet_webhook_*` MCP tools. Each delivery is a CloudEvent (`type`, `source`, `subject`,
`time`, `data`) POSTed with Standard Webhooks headers (`webhook-id`, `webhook-timestamp`,
`webhook-signature`), signed with the endpoint's `whsec_` secret (shown once; rotate any time).
Failed deliveries retry with backoff for about three days; 20 failures in a row switch the endpoint off.

| Event | When |
| --- | --- |
| `campaign.started` / `campaign.resumed` | an approved campaign is run / a paused one runs again |
| `campaign.paused` / `campaign.canceled` | paused / canceled (unsent work dropped) |
| `campaign.completed` | every submission reached a final state (the campaign moves to `completed`) |
| `submission.needs_human` | a submission waits for you (CAPTCHA, account, assisted step) |
| `submission.submitted` | sent to the destination (or marked submitted) |
| `submission.published` / `submission.rejected` | the listing is live / the destination rejected it |
| `submission.failed` / `submission.removed` | skipped or failed / a live listing was taken down |

Endpoints and the outbox live in `webhook_endpoints` / `webhook_deliveries` (migration 5), secrets
sealed with `SUBMITFLEET_SECRET_KEY`. `submitfleet serve` drains the outbox.

## Credit codes and invites

- **Credit codes** (`@profullstack/redeem-credits`) grant Pro days. Redeem under Settings > Plan
  ("Have a code?"), `POST /api/v1/credits/redeem`, `submitfleet redeem CODE` or the
  `submitfleet_redeem_code` MCP tool. Every grant extends `users.pro_until` through one path,
  idempotent on (user, source). Mint on the server: `submitfleet credits mint --days 30 [--max 1]
  [--expires-days 30] [--label L]` (also `credits list`, `credits revoke ID`), run against the
  local database (on the hosted box: `docker exec <app container> node dist/cli.js credits mint ...`).
- **Invites** (`@profullstack/affiliates`): 3 per account at `/invites`, landing at `/i/<code>`.
  The code is remembered on the device and on the emailed sign-in link. A new account (7 days or
  younger) accepts one invite; both people get `SUBMITFLEET_INVITE_BONUS_DAYS` (default 14) Pro
  days, refused for the same mailbox (+tags, Gmail dots), throwaway inboxes, the same network,
  `?ref=` sign-ups and past `SUBMITFLEET_INVITE_MONTHLY_CAP` (default 5) bonuses per inviter per 30 days.
- `?ref=<code>` on any page is first-touch affiliate attribution (cookie `referral_code`).

## Adapters

Every adapter implements `capabilities`, `validate`, `prepare` (no remote writes), `preflight`,
`execute` and `reconcile`; `update` and `withdraw` are optional and otherwise return
`unsupported_operation`. See `src/adapters/types.ts` and the TinyLaunch adapter for the pattern.
An adapter in the code is necessary, never sufficient: a destination counts only after its catalog
record carries contract-test and live-submission evidence through a reviewed registry edit.

## Known gaps against the PRD

- 99+ more qualifying adapters, and the first live TinyLaunch submission.
- The dashboard is plain HTML + JS served by the app rather than Next.js.
- Browser-adapter runtime (isolated profiles, selectors, receipts) is not built.
- Analytics integration: outcomes can be recorded but no provider is connected.

## License

MIT

## Charging

The hosted service meters prepared submissions: `SUBMITFLEET_FREE_SUBMISSIONS` (10) are free, then Pro is
`SUBMITFLEET_PRO_USD` (19) for `SUBMITFLEET_PRO_DAYS` (30) with `SUBMITFLEET_AUTO_PER_PERIOD` (100) automatic submissions, or a
Full launch at `SUBMITFLEET_FULL_USD` (199) for `SUBMITFLEET_FULL_DAYS` (90) with no cap and `POST /api/v1/products/:id/full-launch`,
both through CoinPay's hosted checkout (`/pricing`, `/buy/pro`, `/buy/full`). It is on only when
`COINPAY_API_KEY` and `COINPAY_WEBHOOK_SECRET` are set, with the business webhook at `/hooks/coinpay`; a self-hosted
copy without them is not metered.
