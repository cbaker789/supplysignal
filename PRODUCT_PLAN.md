# SupplySignal: path to a paid pilot

## Initial customer hypothesis

Independent industrial parts distributors with a small purchasing team, open
orders in a spreadsheet/ERP export, and supplier commitments arriving as email
attachments. The buyer is a purchasing manager or operations lead.

Proposed promise: find changed quantities, prices and delivery commitments before
they disappear into an inbox. The app should make the buyer's next action clear
and preserve the source behind the decision.

## First customer evaluation

1. Interview five purchasing managers about their current confirmation workflow.
   Ask for volumes, typical review time, overlooked changes, approval steps and
   existing software. Do not assume they need an additional system.
2. Recruit one consenting design partner. Agree on document access, data retention
   and which fields need human approval. Begin with a bounded sample and a CSV
   export, not an ERP write integration.
3. Build a human-reviewed benchmark across that partner's supplier layouts. Hold
   out entire layouts for evaluation. Include cancellations, partial deliveries,
   revised orders, inconsistent part numbers, ambiguous dates and unit changes.
4. Run in parallel with the buyer's existing process. Record field correctness,
   exception precision/recall, review time, correction rate and model cost.
5. Offer a paid pilot only after the customer accepts the observed reliability
   and the product can meet their access/retention requirements.

## Pricing experiment

Test a company subscription in the $199–$499/month range with a document allowance
and explicit overage rules. These are hypotheses, not validated market prices.
Estimate value from observed review time saved and customer-confirmed outcomes.
Do not count flagged order value as recovered revenue or prevented losses.

## Build sequence after this MVP

**Pilot reliability:** verify the browser flows on desktop/mobile; configure and
evaluate real extraction; add durable processing jobs, retry limits and monitoring;
test backups/restores; implement retention and agreed usage limits.

**Company workspaces:** replace the single-user snapshot with relational orders,
confirmations, source revisions, memberships and append-only activity events;
add shared roles and billing/entitlement enforcement.

**Workflow integration:** build the single mailbox/ERP connector the pilot actually
needs; preserve approvals and revision history; add actual receipts if measuring
supplier delivery performance. Keep outbound messages as drafts until authorized.

**Model improvement:** accumulate customer-approved corrections, identify repeated
errors, and compare prompt/schema changes or a small fine-tune against the held-out
benchmark. Model improvements must reduce real review effort or error rates.

## Portfolio presentation

Show a two-minute workflow: import orders, inspect a changed confirmation, explain
the source-backed differences, record a resolution and export the result. Present
the architecture, evaluation method, measured results and current limitations.
Label sample data as synthetic. Add actual pilot metrics only after measurement.

Suggested resume wording once deployed and evaluated:

> Built a supply-chain exception-management application combining multimodal
> supplier-document extraction, deterministic purchase-order reconciliation,
> protected source storage and auditable review workflows; processed [N] documents
> with [measured critical-field accuracy] and reduced buyer review time by [X%].
