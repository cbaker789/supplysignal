# SupplySignal

A working procurement exception-management MVP. Import open purchase orders,
review supplier confirmations, flag changed commitments, assign follow-ups and
keep a record of decisions.

## Try it immediately

Open `examples/SupplySignal_browser_demo.html` in a modern browser. It is a
self-contained application, includes synthetic sample records, and persists its
workspace and uploaded sources in IndexedDB on that browser/device. It makes no
external requests and does not run an AI model. The footer identifies this mode.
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

Open `http://127.0.0.1:4173`. The development server binds loopback only and uses
the fixed local-owner identity. Do not expose it to a network or use it as a
multiuser production server. Durable records are stored in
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

## Implemented workflow

- CSV import with validation and a preview. Duplicate PO-number/line combinations
  cannot overwrite existing confirmations.
- Quantity shortfalls/overages, delivery-date delays, and price increases above
  configurable tolerances.
- Split delivery schedules: sum scheduled quantities and identify late units.
- Unit and currency mismatches go to review; there is no inferred conversion.
- Ship dates remain distinct from delivery commitments.
- Side-by-side PO/confirmation review, document attachments and source excerpts.
- PDF, PNG, JPG, text and email-file storage, up to 8 MB per source.
- Assignment, internal notes, open/in-review/resolved statuses and an audit trail.
- Supplier confirmation coverage and current-commitment metrics.
- Spreadsheet-safe CSV exports, search, supplier filters and pagination.
- Optimistic concurrency checks to prevent stale tabs overwriting newer work.
- Optional AI-extracted suggestions, always reviewed before acceptance.

The flagged order-value metric is the original value of unresolved flagged lines,
not a savings estimate. Mixed currencies are not summed into one amount. Supplier
metrics describe commitments, not actual delivery performance.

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

The suite covers the commercial discrepancy example, split deliveries, missing
dates, unit/currency mismatches, tolerance boundaries, malformed imports, atomic
import behavior, formula-safe exports, durable end-to-end API workflow,
user isolation, document ownership, stale-write rejection and extraction parsing.
GitHub Actions is included.

In the authoring environment, local listening ports and outbound DNS were
restricted. Automated in-process API tests passed; interactive browser QA and
remote publication could not be completed. See `BUILD_STATUS.md` for the
validated delivery state.

## Before a paid customer pilot

- Evaluate critical-field extraction and exception precision/recall on held-out
  documents from consenting customers; hold out supplier layouts.
- Measure buyer review time and inference cost per document. Synthetic examples
  do not establish customer savings or extraction accuracy.
- Add shared organization membership/roles, billing and usage enforcement if
  multiple users need the same company workspace.
- Add durable processing jobs, rate limits, operational monitoring, backup/
  restore verification and a documented retention policy.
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
