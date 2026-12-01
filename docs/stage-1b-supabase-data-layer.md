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
