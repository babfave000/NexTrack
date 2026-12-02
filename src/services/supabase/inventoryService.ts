import { db } from '../../db/dexie';
import { requireSupabase } from '../../lib/supabase';
import { enqueueOpeningInventory, syncCatalogueOutbox } from './catalogueOutboxService';
import type { Database } from '../../types/supabase';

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

export async function hasPendingOpeningInventory(businessId: string, locationId: string): Promise<boolean> {
  const { requireSupabase } = await import('../../lib/supabase');
  const client = requireSupabase();
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  const actorId = data.session?.user.id;
  if (!actorId) return false;
  const rows = await db.syncOperations.where('actorUserId').equals(actorId).toArray();
  return rows.some((operation) =>
    operation.businessId === businessId &&
    operation.operationType === 'inventory.opening.post' &&
    operation.aggregateKey === `inventory-opening:${businessId}:${locationId}` &&
    operation.status !== 'synced'
  );
}

export async function postOpeningInventory(input: {
  businessId: string;
  locationId: string;
  lines: OpeningInventoryLine[];
  dependsOn?: string[];
}): Promise<{ status: 'synced' | 'pending' | 'blocked' | 'needs_review'; result: Record<string, unknown> | null; message: string | null }> {
  const operation = await enqueueOpeningInventory(input);
  try {
    await syncCatalogueOutbox(input.businessId);
  } catch {
    // The durable record remains pending. Network/auth recovery can retry it
    // with the same operation UUID and exact payload.
  }
  const saved = await db.syncOperations.get(operation.id!);
  return {
    status: saved?.status === 'synced' ? 'synced'
      : saved?.status === 'blocked' ? 'blocked'
        : saved?.status === 'needs_review' ? 'needs_review' : 'pending',
    result: saved?.result ?? null,
    message: saved?.lastError ?? null,
  };
}
