-- Index the business foreign key on private operation receipts.
begin;
create index if not exists client_operation_receipts_business_id_idx
  on private.client_operation_receipts(business_id);
commit;
