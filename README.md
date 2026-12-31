# SupplySignal

A working procurement exception-management MVP. Import open purchase orders,
refresh supplier commitments, manage daily follow-ups, record decisions and
actual receipts, and collaborate in shared local workspaces.

## Try it immediately

Open `examples/SupplySignal_browser_demo.html` in a modern browser. It is a
self-contained application, includes synthetic sample records, and persists its
workspace and uploaded sources in IndexedDB on that browser/device. It makes no
external requests and offers rules-based quick reports without an AI model. The footer identifies this mode.
Use the import template from the app, or `examples/open_orders.csv`, to try your
own order lines. Clear the sample from Workspace settings before starting fresh.

Browser demo data do not sync with the server application. Local-file storage
policies vary by browser; use the server version if storage is unavailable.

## Run the server application

Requires Node.js 22.13 or later (Node.js 24 recommended). There are no npm
dependencies and no package installation is required.

```sh
cd supplysignal
node scripts/dev.mjs
```

Open `http://127.0.0.1:4173` and choose **Create an account**, or sign in with an
existing local account. The development server binds loopback only. Do not expose
it to a network or use it as a multiuser production server. Durable records are stored in
`.local/supplysignal.sqlite`; source documents are stored in `.local/objects`.
Restart the server after changing source files; the startup command rebuilds it.

Optional configuration is documented in `.env.example`. Copy it to `.env.local`
and set the values you need. Secrets and local data are ignored by Git.

## Open from the macOS Desktop or Dock

With Node.js 22.13 or later installed, run this once from the project folder:

```sh
npm run desktop
```

This creates **SupplySignal.app** on your Desktop. Double-click it to start the
server in the background and open SupplySignal in your default browser. You can
also drag the app into your Dock. No terminal command is needed for subsequent
launches, and no Python virtual environment is required for the core app.

The launcher reuses an already running server and honors `PORT` in `.env.local`
(default: `4173`). Closing the browser leaves the server running. To stop a server
started by the launcher, open Activity Monitor, select its **SupplySignal**
process, and choose **Quit**. Double-click the app again to restart it, including
after changing source files. Server output is saved in `.local/server.log`.

The launcher uses this checkout and the Node.js installation that created it.
Keep both in place, or run `npm run desktop` again after moving the project or
changing Node.js installations. The generated `.app` stays on your Desktop;
its source and installer are tracked in Git so each Mac can create its own copy.
It uses the same `.local` data as `npm run dev` and does not bundle Node.js or
the optional AI extraction service.

## Phone verification with Twilio Verify

The local server and Desktop app offer optional SMS two-factor authentication.
Hosted Sites use their own sign-in. The standalone HTML demo has no accounts.

1. Set up a [Twilio Verify service](https://www.twilio.com/docs/verify/api/verification) with six-digit SMS codes.
2. Fill in `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_VERIFY_SERVICE_SID`
   in the project's ignored `.env.local` file. See `.env.example`. Restart the server.
3. Sign in and open **My account → Enable phone verification**. Enter your mobile
   number with country code and your current password. Enter the SMS code to enroll.
4. Sign out and sign back in. After the password check, enter the code sent to
   your enrolled number. Each challenge lasts up to five minutes with five tries.
   Start over to request another message. SMS charges may apply.

Enabling or disabling verification signs out other sessions. To change numbers,
disable verification using the current password and old phone, then enroll the
new number. Do this before losing access to the old number. There is no lost-phone
recovery flow. Password resets retain the phone requirement, and enrolled accounts
cannot sign in while Twilio is unavailable. The database stores the enrolled number.
Twilio receives the number and checks the code. No codes are saved locally.

## Local accounts and password recovery

The server and Desktop app support account creation, sign-in, sign-out, profile
name changes, and password changes through **My account** in the sidebar. Each
account has a separate purchasing workspace and document collection. Email
addresses are case-insensitive; passwords must be 12–128 characters (at most
256 UTF-8 bytes). Changing or resetting a password signs out every session.

On the sign-in screen, select **Forgot password?** and enter the account email.
For this branch, delivery is a **local demo**: no email is sent. Open the project
folder in Finder, press **⌘⇧.** to reveal hidden folders, then open the newest
HTML email in `.local/mail`. Its link opens the password reset form. Links expire
after 15 minutes, work once, and are replaced when a new reset is requested.
The same confirmation is displayed for existing and unknown accounts.

Demo emails are private files accessible to the Mac's filesystem user; they are
never served by the app or included in API responses. Keep `.local` private and
delete old preview emails when finished. Accounts are stored in the existing
SQLite database and survive restarts. Email ownership is **not verified** in this
demo. Real email delivery and verification must be integrated before using these
accounts outside local development.

Passwords use Node's native scrypt with a random salt and the
[OWASP recommended scrypt parameters](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
Session and reset tokens are random, stored only as hashes in SQLite, and expire.
Session cookies are HttpOnly and SameSite=Strict; they use loopback HTTP for local
development. Account mutations require same-origin application requests, and
authentication attempts have persistent rate limits. The reset flow follows the
[OWASP password recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
for expiring, single-use links and session revocation.

Hosted Sites continue to use ChatGPT's trusted sign-in and account recovery;
these local accounts are not deployed to the Cloudflare Worker. The standalone
HTML browser demo remains account-free and uses its existing IndexedDB storage.

### Moving a workspace from the earlier local version

Existing data under the old `local-owner` identity is preserved and is **not
automatically assigned to a new account**. To move it, create the intended
account, leave that account's workspace empty, and run this once from the project
folder (substitute its email address):

```sh
node scripts/claim-local-workspace.mjs you@example.com
```

This local administrative operation transfers the workspace and document
ownership, refuses to overwrite an account with activity, and leaves source
files in place. Reload the app afterward. Copy `.local` as a backup before
transferring data you need to keep.

## Ask AI

Sign in to the local website or Desktop app, import orders or explore the sample,
then choose **Ask AI** in the top bar. Try “Which deliveries are late?” followed
by “Draft a follow-up for the first one.” Click a matching line to review it.
The assistant cannot send messages or change records.

The local server uses Ollama on the same computer at 127.0.0.1 port 11434.
Start Ollama with the installed `qwen3:8b` model or set `ASSISTANT_MODEL` in
`.env.local` to another installed local model supporting structured responses,
then restart SupplySignal. No API key is required. Use local models only.

The model selects a report and optional search term. SupplySignal filters the
signed-in workspace and computes counts. The model receives the question, up to
two previous exchanges, and up to eight matching lines ordered by severity and
requested date. It does not receive uploaded files or internal notes. Verify
generated answers against the linked records. Chat stays in the tab until a
reload, workspace edit, sign-out or **New chat**.

If Ollama is unavailable or busy, the website labels results as quick reports.
The standalone HTML demo and hosted Worker also use these reports. They support
the suggested questions and PO lookup without model-generated replies.

## Implemented workflow

- CSV import and repeatable refresh with column mapping, saved templates, and
  new/changed/unchanged previews. Refresh preserves confirmations and buyer work.
- Quantity shortfalls/overages, delivery-date delays, and price increases above
  configurable tolerances.
- Split delivery schedules: sum scheduled quantities and identify late units.
- Unit and currency mismatches go to review; there is no inferred conversion.
- Ship dates remain distinct from delivery commitments.
- Side-by-side PO/confirmation review, document attachments and source excerpts.
- PDF, PNG, JPG, text and email-file storage, up to 8 MB per source.
- Daily work views, saved filters, sorting, table density, bulk assignment,
  follow-up dates, supplier contacts and linked correspondence records.
- Explicit accept/correct/escalate/close decisions, separate accepted commitments,
  previous PO/proposal history, and an audit trail without automatic truncation.
- Partial receipts, packing-slip attachments, correction history and supplier
  delivery metrics based on recorded receipts.
- Supplier confirmation coverage and current-commitment metrics.
- Spreadsheet-safe CSV exports, search, supplier filters and pagination.
- Optimistic concurrency checks to prevent stale tabs overwriting newer work.
- Optional AI-extracted suggestions, always reviewed before acceptance.

The flagged order-value metric is the current PO value of unresolved flagged lines,
not a savings estimate. Mixed currencies are not summed into one amount. Supplier
commitment metrics remain separate from actual receipt metrics. Delivery metrics
only describe the receipts recorded in SupplySignal, not an external ERP feed.

## Buyer workspace workflows

**My work today** opens by default. Use Assigned to me (matching your account name
or email), Follow-up overdue, Unconfirmed due within seven days, and Waiting on
supplier. The overdue view includes active lines with follow-up dates before the
local calendar date. Open a line to set its owner, next action, deadline and notes.
Use checkboxes to assign up to 200 lines together. Sort by table headings; save a
filter/sort combination or switch row density. Saved views are specific to this
browser, account and workspace.

**Import orders** defaults to refresh mode. Map the columns in an ERP CSV export,
save the mapping, then inspect every new, changed and unchanged line. Refresh
updates PO fields and reopens changed lines; it retains buyer ownership, notes,
confirmations, accepted commitments, receipts and decision history. It never
removes lines omitted from the export. Duplicate rows in one file are rejected.
Supplier, SKU, unit and currency identity changes require separate review. The
first PO baseline and subsequent revisions remain available in the review panel.

**Supplier follow-up** supports editable drafts, supplier contacts, and manually
recorded sent emails, replies and calls, each attached to a specific PO line.
Saving a draft does not send it. Recording an already-sent email sets Waiting on
supplier; recording a reply sets In review. Set a follow-up date to bring it into
the daily queue. There is no mailbox connection, automatic email sending, or
supplier-facing portal in this release.

**Decisions** require a reason. Accepting a proposal snapshots the accepted
quantity, price and delivery date without rewriting the PO. A later proposal or
changed PO reopens review and preserves the previous acceptance. Unit/currency
mismatches must be resolved before acceptance. Use Request correction, Escalate,
or Close with reason for the other outcomes.

**Receiving** records partial deliveries, actual dates, packing-slip references
and optional uploaded evidence. Outstanding quantities use the accepted quantity,
or the current PO when no proposal has been accepted. Receipts cannot exceed that
quantity. Correct a receipt by voiding it with a reason, then enter the replacement;
the original evidence remains. Supplier cards distinguish current commitments
from completed-line on-time performance and 30/60/90-day receipt-event counts.
Due dates are captured at receipt time so later PO edits do not rewrite history.
These measures do not infer unrecorded deliveries or inventory availability.

## Shared local workspaces

Open **Team and workspaces** in the local server app. A manager creates an
invitation for a teammate's account email and shares its code privately. The
recipient signs in (or creates a local account), opens the same screen, and
accepts the code. Invitations expire in seven days and are single-use. They are
not emailed. Switching workspaces preserves each account's personal workspace.

- Managers invite/revoke members, approve or close decisions, and manage settings.
- Buyers import, review confirmations, assign work, follow up and record receipts.
- Viewers read, export and ask questions without changing workspace data.

The server checks roles for each request. Removing a member immediately removes
access to shared orders and documents. A separate team log retains invitation and
permission changes. Shared local workspaces are for accounts using this Mac's
loopback server; this does not turn the development server into a network service.
Hosted Sites retain host-managed identity and isolated workspaces. Account and
password recovery remain the local demo mechanism described above.

## Full local backup and restore

Stop the SupplySignal server first (Activity Monitor → SupplySignal → Quit for
the desktop launcher, or Ctrl-C in its terminal). Then run:

```sh
npm run backup
# Or specify a new destination folder outside .local:
npm run backup -- /path/to/new-backup-folder

# Restore an existing backup:
npm run restore -- /path/to/backup-folder
```

Backups include a consistent SQLite snapshot (accounts, workspaces, all retained
history, team access) and uploaded document objects. The default destination is
an ignored `.backups/` folder. Database integrity and referenced document files
are checked before completion. Backups contain private account and supplier data;
keep them in a protected location. Environment credentials are not included.

Restore validates the backup before replacing live data. Previous data is retained
in `.local/restore-previous-<timestamp>`; sessions, reset links, pending SMS
challenges and invitations are invalidated so users sign in again. Passwords and
enrolled phone factors are preserved. Restart SupplySignal after completion.
The round-trip test checks records, document contents, rollback prerequisites and
session invalidation. Backups should also be copied to a separate storage device.

`SUPPLYSIGNAL_DATA_DIR` selects a different local data directory for development
or isolated testing. A process lock prevents the server and backup/restore tools
from writing to the same directory concurrently. The standalone HTML demo keeps
its separate browser storage; these backup commands cover the local server only.

## Optional Hugging Face model extraction

The included gateway in `services/extraction/` renders PDF pages with PDFium and
sends page images, images or text to a separately running OpenAI-compatible vision
endpoint. The default model identifier is
`Qwen/Qwen3-VL-4B-Instruct`. Model weights and inference are not bundled. You must
provide a suitable model deployment; this project does not start paid compute.

1. Deploy a vision model compatible with OpenAI-style `image_url` content. Point
   `VISION_API_URL` at its `/v1/chat/completions` endpoint.
2. Install the gateway dependency in a virtual environment:

   ```sh
   python3 -m venv .venv
   .venv/bin/pip install -r services/extraction/requirements.txt
   ```

3. Set `EXTRACTOR_TOKEN`, `VISION_API_URL`, `VISION_MODEL` and, if needed,
   `VISION_API_KEY` in the gateway process environment. Run:

   ```sh
   .venv/bin/python services/extraction/server.py
   ```

4. Set `EXTRACTOR_URL=http://127.0.0.1:8091/extract` and the same
   `EXTRACTOR_TOKEN` in `.env.local`; restart the app. The API will report that
   extraction is connected. Upload a source, select it in the confirmation form,
   and choose **Extract suggestions**.

The extraction gateway also has a Dockerfile. For a hosted app, the gateway must
be reachable over authenticated HTTPS; configure its URL and token through the
hosting provider's secret/environment management. Never place secrets in the
browser code or hosting manifest.

PDF extraction rejects documents longer than six pages rather than silently
dropping pages. Text documents longer than 40,000 characters require splitting.
Every extracted field is a suggestion. Missing/ambiguous facts require review.
The real vision model and PDF-rendering dependency were not available in the
authoring environment, so model accuracy and GPU latency are **unverified**.

## Architecture and hosting

```text
public/                      Browser UI, no third-party runtime dependencies
src/core.mjs                 Shared validation and reconciliation rules
src/demo.mjs                 Explicitly synthetic example workspace
src/worker.mjs               Authenticated API and document routes
drizzle/0000_workspace.sql   Durable workspace/document schema
scripts/dev.mjs              Loopback server with native Node SQLite
scripts/install-macos-launcher.mjs  Creates the Desktop/Dock application
scripts/launch-macos.mjs      Starts or reuses the local server for the launcher
scripts/local-auth.mjs        Local accounts, sessions, and demo password recovery
scripts/accounts.sql          Local account schema (created automatically)
scripts/claim-local-workspace.mjs  Explicit migration of an earlier local workspace
scripts/build.mjs            Self-contained Cloudflare Worker build
scripts/browser-demo.mjs     Standalone IndexedDB demo export
services/extraction/         Optional Python document-to-vision gateway
tests/                      Core, API and extraction-parser checks
```

The hosted Worker expects Sites-provided `DB` (D1), `BUCKET` (R2), and trusted
`oai-authenticated-user-id` headers. Each authenticated user owns a separate
workspace; all document access and state changes are scoped by that ID. The
registered Site remains private. No public deployment has been completed.

```sh
node scripts/build.mjs
```

This produces `dist/server/index.js` plus the hosting manifest. Publish through
the Sites source synchronization and deployment workflow, preserving
`.openai/hosting.json` and its project ID. Include the `drizzle/` migrations.
Do not copy this Worker behind a proxy that trusts caller-supplied identity
headers; a different host needs its own verified authentication middleware.

The initial implementation stores one bounded workspace snapshot per user, with
revision checks. It is suitable for a pilot, not an unbounded ERP replica. Limits:
2,000 imported lines per file, 5,000 lines per workspace, a 1.5 MB serialized
workspace, 200 documents and the latest 1,000 audit events. Before scaling, migrate
order lines, confirmations, memberships and audit events to separate tables.

## Validation

```sh
node scripts/build.mjs
node --test tests/*.test.mjs
python3 -m unittest discover -s tests -p '*_test.py'
node scripts/browser-demo.mjs
```

The suite also covers account registration, login/logout, local workspace
isolation, profile updates, password changes, session expiry and revocation,
single-use and expired reset links, concurrent reset attempts, CSRF checks, and
persistent authentication rate limits.

The suite covers the commercial discrepancy example, split deliveries, missing
dates, unit/currency mismatches, tolerance boundaries, malformed imports, atomic
import behavior, formula-safe exports, durable end-to-end API workflow,
user isolation, document ownership, stale-write rejection and extraction parsing.
GitHub Actions is included.

In the authoring environment, local listening ports and outbound DNS were
restricted. Automated in-process API tests passed; interactive browser QA and
remote publication could not be completed. See `BUILD_STATUS.md` for the
validated delivery state.

The account-management branch was subsequently checked on macOS in a real
browser: registration, profile editing, sign-out, demo password recovery, and
sign-in after reset passed, with desktop and mobile layouts inspected.

## Before a paid customer pilot

- Evaluate critical-field extraction and exception precision/recall on held-out
  documents from consenting customers; hold out supplier layouts.
- Measure buyer review time and inference cost per document. Synthetic examples
  do not establish customer savings or extraction accuracy.
- Add shared organization membership/roles, billing and usage enforcement if
  multiple users need the same company workspace.
- Add durable processing jobs, rate limits, operational monitoring, off-device backup scheduling and a documented retention policy.
- Track PO revisions and actual receipts before offering supplier on-time
  delivery scores, stockout predictions or automatic ERP updates.

No ERP integration, email sending, billing, stockout prediction, production SLA
or automatic purchasing is represented as implemented.

## Commercial model licensing

The [Qwen model card](https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct) lists
Apache 2.0. The [pypdfium2 project](https://github.com/pypdfium2-team/pypdfium2#licensing)
documents Apache 2.0/BSD licensing and the notices required for bundled PDFium
dependencies. Preserve the applicable notices for the exact weights, renderer,
serving stack and dependencies you deploy. This project grants no rights to
third-party software. The PDF renderer is protected by a mutex because PDFium
does not support concurrent calls across threads.
