-- Enforce the idempotent server RPC as the only client product-creation path.
begin;
revoke insert, update, delete on public.products from public, anon, authenticated;
commit;
