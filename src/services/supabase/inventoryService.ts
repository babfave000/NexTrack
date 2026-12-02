import { requireSupabase } from '../../lib/supabase';
import type { Database, Json } from '../../types/supabase';

type Business = Database['public']['Tables']['businesses']['Row'];
type Location = Database['public']['Tables']['business_locations']['Row'];
type Product = Database['public']['Tables']['products']['Row'];
type Balance = Database['public']['Views']['inventory_balance_summary']['Row'];

export interface OpeningInventoryLine {
  productId: string;
  quantity: string;
  unitCost: string | null;
  valuationBasis?: 'supplier_invoice' | 'historical_record' | 'owner_estimate' | 'donation' | 'other';
  valuationNote?: string;
}

async function requireUser() {
  const client = requireSupabase();
  const { data, error } = await client.auth.getUser();
  if (error) throw error;
  if (!data.user) throw new Error('Sign in to access cloud inventory.');
  return client;
}

export async function listInventoryBusinesses(): Promise<Business[]> {
  const client = await requireUser();
  const { data, error } = await client.from('businesses').select('*').eq('is_active', true).order('created_at');
  if (error) throw error;
  return data ?? [];
}

export async function listInventoryLocations(businessId: string): Promise<Location[]> {
  const client = await requireUser();
  const { data, error } = await client.from('business_locations').select('*')
    .eq('business_id', businessId).eq('is_active', true).order('created_at');
  if (error) throw error;
  return data ?? [];
}

export async function listInventoryProducts(businessId: string): Promise<Product[]> {
  const client = await requireUser();
  const { data, error } = await client.from('products').select('*')
    .eq('business_id', businessId).eq('is_active', true).order('name');
  if (error) throw error;
  return data ?? [];
}

export async function listInventoryBalances(businessId: string, locationId: string): Promise<Balance[]> {
  const client = await requireUser();
  const { data, error } = await client.from('inventory_balance_summary').select('*')
    .eq('business_id', businessId).eq('location_id', locationId).order('product_id');
  if (error) throw error;
  return data ?? [];
}

export async function hasOpeningInventory(businessId: string, locationId: string): Promise<boolean> {
  const client = await requireUser();
  const { data, error } = await client.from('inventory_opening_sessions').select('id')
    .eq('business_id', businessId).eq('location_id', locationId).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export async function postOpeningInventory(input: {
  businessId: string;
  locationId: string;
  lines: OpeningInventoryLine[];
}) {
  if (!input.lines.length) throw new Error('Add at least one product to the opening inventory.');
  const seen = new Set<string>();
  const lines = input.lines.map((line) => {
    if (!line.productId || seen.has(line.productId)) throw new Error('Each product can appear only once.');
    seen.add(line.productId);
    if (!/^\\d+(?:\\.\\d{1,12})?$/.test(line.quantity) || Number(line.quantity) <= 0) {
      throw new Error('Quantities must be positive decimals with up to 12 decimal places.');
    }
    if (line.unitCost !== null && (!/^\\d+(?:\\.\\d{1,12})?$/.test(line.unitCost) || !line.valuationBasis || !line.valuationNote?.trim())) {
      throw new Error('Valued stock requires a valid unit cost, valuation basis and note.');
    }
    return {
      product_id: line.productId,
      quantity: line.quantity,
      unit_cost: line.unitCost,
      ...(line.unitCost === null ? {} : {
        valuation_basis: line.valuationBasis,
        valuation_note: line.valuationNote?.trim(),
      }),
    };
  });
  const client = await requireUser();
  const { data, error } = await client.rpc('post_inventory_opening_idempotent', {
    p_operation_id: crypto.randomUUID(),
    p_business_id: input.businessId,
    p_location_id: input.locationId,
    p_lines: lines as unknown as Json,
  });
  if (error) throw error;
  return data;
}
