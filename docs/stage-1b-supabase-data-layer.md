# NexTrack Stage 1B — Supabase data layer

## Scope
This stage introduces a typed browser client and tenant-scoped services for:
- listing the signed-in user's businesses;
- creating a business through the atomic `create_business` RPC;
- listing measurement units and active products;
- creating measurement units and catalogue products.

## Authentication boundary
The Stage 1A schema references `auth.users` and authorizes rows using `auth.uid()`. The current application authenticates with Firebase and mirrors users into Dexie. A Firebase UID is not a Supabase Auth UID, and Firebase authentication does not create a Supabase JWT. Therefore these services require a valid Supabase Auth session and intentionally fail closed if one is absent. Never pass Firebase UIDs as Supabase user IDs and never put a Supabase service-role key in browser code.

The next step is a deliberate dual-identity adapter: preserve Firebase/Dexie login and offline behavior while establishing a Supabase Auth session for cloud operations. Existing Firebase users will need a one-time authenticated account-linking flow. No Firebase removal or local data migration is part of this stage.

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

- Dexie v9 stores durable, business-scoped operations with stable UUIDs, enqueue sequence, dependencies, attempts, delivery state and server result.
- `enqueueProductCreate` persists a product-create operation before network delivery. It rejects missing, cross-business or not-yet-persisted dependencies.
- `syncCatalogueOutbox` processes operations sequentially and only delivers an operation after all dependencies have server-accepted receipts.
- Product creation uses `create_catalogue_product_idempotent`. The server locks each (user, operation UUID), compares the complete canonical payload on replay, and records the receipt atomically with the product insert. A retry after a lost response returns the original product instead of inserting a duplicate.
- Transient/network/auth/rate-limit/server failures remain pending with the same operation UUID. Other validation or authorization failures move to `needs_review`; descendants are blocked rather than silently skipped.
- The outbox is deliberately scoped to catalogue product creation. Business onboarding and unit creation require online calls in this increment; stock, sales, purchasing and payments are not queued or synced.
- Existing inventory screens still write to the legacy Dexie product model. The outbox is a tested service foundation and is not yet a full UI cutover or a cross-device pull/merge implementation.
