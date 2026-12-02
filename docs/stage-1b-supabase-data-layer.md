# NexTrack Stage 1B — Supabase data layer

## Scope
This stage introduces a typed browser client and tenant-scoped services for:
- listing the signed-in user's businesses;
- creating a business through the atomic `create_business` RPC;
- listing measurement units and active products;
- creating measurement units and catalogue products.

## Authentication boundary
Supabase Auth is the only authentication authority. The local Dexie profile is a compatibility/cache record keyed to the Supabase Auth UUID; it does not authenticate the user. Business and catalogue services require a valid Supabase session and fail closed when it is absent. Never pass a local numeric Dexie ID as a cloud identity and never put a Supabase service-role or secret key in browser code.

Firebase SDK, configuration, auth service and Firestore sync code have been removed. Dexie v8 clears legacy locally stored passwords and session rows. No Firebase account linking or Firebase data migration is required.

## Environment
Configure these public browser variables in the app host and local environment:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

Only the Supabase publishable/anon key belongs in the browser. The service-role key must remain server-side.

## Data integrity
- Business creation always uses the atomic RPC.
- Product creation requires an existing base measurement unit; the database trigger attaches it as the default purchase/sales unit.
- Product stock, cost and selling prices are deliberately not written here. Inventory and financial posting remain outside Stage 1A/1B.
- All reads/writes remain protected by database RLS and capability checks.


## Durable catalogue outbox

- Dexie v10 stores durable operations scoped to both the Supabase user UUID and business UUID, with cryptographically generated operation IDs, enqueue sequence, dependencies, attempts, delivery state and server result. Legacy preview queue rows without an attributable user are preserved as `needs_review` rather than reassigned.
- `enqueueProductCreate` persists a product-create operation before network delivery. It rejects missing, cross-business or not-yet-persisted dependencies.
- `syncCatalogueOutbox` processes operations sequentially and only delivers an operation after all dependencies have server-accepted receipts.
- Product creation uses `create_catalogue_product_idempotent`. The server locks each (user, operation UUID), verifies every dependency has an accepted receipt for the same user and business, compares the complete canonical payload (including dependencies) on replay, and records the receipt atomically with the product insert. A retry after a lost response returns the original product instead of inserting a duplicate.
- Transient/network/auth/rate-limit/server failures remain pending with the same operation UUID. Other validation or authorization failures move to `needs_review`; descendants are blocked rather than silently skipped.
- The outbox is deliberately scoped to catalogue product creation. Business onboarding and unit creation require online calls in this increment; stock, sales, purchasing and payments are not queued or synced.
- Existing inventory screens still write to the legacy Dexie product model. The outbox is a tested service foundation and is not yet a full UI cutover or a cross-device pull/merge implementation.


## Cloud catalogue UI

The protected `/cloud-catalogue` route exposes the Stage 1A business, measurement-unit and cloud product services. It is intentionally separate from the legacy `/inventory` route so the old local stock/pricing model is not presented as if it were already migrated. Product creates are written to the account-scoped Dexie outbox first, then delivered through the idempotent PostgreSQL RPC when online. The page can retain an already-loaded business and unit selection while offline; initial business/unit discovery and creation still require a connection.

## Migration history alignment

Migration filenames use the exact version identifiers recorded by the connected NexTrack Supabase project's migration history. This keeps local repository migration discovery aligned with the already-applied remote migrations.


## Database security notes

The public `create_business` and `create_catalogue_product_idempotent` RPCs intentionally use `SECURITY DEFINER` because they perform atomic writes that span protected rows and private receipt storage. Both use an empty fixed search path, explicitly require `auth.uid()`, and enforce business capability checks. Their execute grants are restricted to `authenticated`; anon has no execute grant. Internal receipt helpers are not executable by client roles, and the private receipt table has RLS enabled with no client table grants or policies. The Supabase advisor reports expected SECURITY DEFINER warnings for the authenticated atomic-write RPCs (business onboarding, product create/update, and unit lifecycle/conversion operations) and an informational RLS-without-policy notice for the inaccessible private receipt table. These RPCs use an empty fixed search_path, explicit auth.uid/capability checks and authenticated-only execute grants; the receipt helpers and tables are not directly accessible to clients.


## Revision-checked product editing

The Cloud Catalogue supports edits to descriptive product fields through a separate durable outbox operation. Each edit records the product UUID and revision observed when the edit form was opened. PostgreSQL locks the product row, checks the expected revision, applies the edit and records its idempotency receipt in one transaction. The database increments the revision. A stale edit returns a serialization conflict and is moved to `needs_review`; it is never automatically retried against a newer revision. The product base unit is deliberately immutable through this edit path.


## Product purchase/sales units and conversion versions

The Cloud Catalogue can create measurement units through the durable outbox, attach existing units to a product as purchase and/or sales units, retire a product-unit mapping, and record immutable conversion versions. A product's base unit is attached automatically at product creation and cannot be retired. Unit dimensions must match the product base-unit dimension. A conversion factor means the number of destination units represented by one source unit (for example, 1 case = 12 each). Factors are sent as decimal strings and stored as PostgreSQL `numeric(30,12)`.

Every mutation has a stable operation UUID and server receipt. Product-unit mutations serialize on the product row. Conversion versions advance sequentially per directed unit pair; the previous version remains intact. New conversions reject inactive or retired mappings, while historical versions remain readable. Measurement-unit, product-unit and conversion writes are restricted to authenticated RPCs; direct client table inserts/updates/deletes are revoked for measurement units, product units, conversions, and products. Product creation and product edits must use their idempotent RPCs; edits additionally require the exact current revision. The acceptance test covers idempotent unit creation, dependency receipts, dimensional mismatch, base-unit retirement rejection, immutable version progression, replay, and retired-unit rejection.

## Stage 1C inventory opening foundation

The first inventory increment adds a cloud-only opening-stock workflow on top of the Stage 1A business/catalogue schema.

- `inventory_opening_sessions` enforces one opening post per business location and stores the operation UUID, actor, canonical request payload and replay result.
- `inventory_movements` is an immutable append-only ledger. The authenticated client has no direct write privileges; inventory corrections must be separate future movement types.
- `inventory_balances` stores four independent quantity buckets: sellable valued, sellable unvalued, quarantined valued and quarantined unvalued. Physical on-hand is derived as the sum of all four.
- The balance summary exposes valued/unvalued quantity, carrying value and weighted-average cost. Unvalued stock remains visible and has no fabricated cost.
- `post_inventory_opening_idempotent` is an authenticated-only atomic RPC. It validates the active default location, product ownership/activity, positive base-unit quantities, valuation metadata, one product line per submission, and operation replay. The business row serializes opening attempts; all lines and movements commit or roll back together.
- The opening RPC accepts decimal strings for quantities and unit costs. Valued stock requires a valuation basis and note; unvalued stock must omit valuation metadata.
- `/cloud-inventory` provides the cloud opening and balance screen. Opening submissions are persisted to the Dexie operation outbox before delivery, retain a stable operation UUID and canonical payload, and use the same idempotent RPC on retry. Dependencies must already exist in the same user's same-business outbox and be accepted before the opening post is delivered. If the device is offline after business/catalogue data has loaded, the opening operation remains pending locally; initial business/product discovery and balance refresh still require connectivity. The legacy `/inventory` page is not represented as migrated.
- `supabase/tests/stage_1c_inventory_opening_acceptance.sql` covers valued and unvalued opening stock, WAC calculation, idempotent replay, one opening per location, and denial of direct movement updates. The test transaction rolls back its fixture data.

The Stage 1C SQL acceptance script was executed against the linked NexTrack Supabase project without SQL errors. The client outbox reuses the existing dependency and retry engine; it stores line payloads as canonical JSON text to preserve the existing IndexedDB outbox schema. A pending opening blocks duplicate submissions for that location in the UI. The page retries pending operations on initial online load and when the browser emits its online event. Terminal rejected operations remain in the outbox for review; a corrected submission uses a new operation UUID. The UI caps a submission at the server's 500-line limit.
