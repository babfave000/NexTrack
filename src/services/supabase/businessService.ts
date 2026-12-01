import { requireSupabase } from '../../lib/supabase';
import { enqueueMeasurementUnit, syncCatalogueOutbox } from './catalogueOutboxService';
import type { Database } from '../../types/supabase';
import { db } from '../../db/dexie';

type Business = Database['public']['Tables']['businesses']['Row'];
type Product = Database['public']['Tables']['products']['Row'];
type MeasurementUnit = Database['public']['Tables']['measurement_units']['Row'];

export interface CreateBusinessInput {
  name: string;
  currencyCode: string;
  defaultLocationName?: string;
  legalName?: string | null;
}

export interface CreateProductInput {
  businessId: string;
  name: string;
  baseUnitId: string;
  description?: string | null;
  sku?: string | null;
  barcode?: string | null;
  brand?: string | null;
  category?: string | null;
  supplierName?: string | null;
  lowStockThreshold?: number;
}

async function requireCloudUser() {
  const client = requireSupabase();
  const { data, error } = await client.auth.getUser();

  if (error) throw error;
  if (!data.user) {
    throw new Error(
      'Your cloud account is not linked yet. Sign in to the NexTrack cloud account before using business and catalogue cloud data.',
    );
  }

  return { client, user: data.user };
}

export async function listMyBusinesses(): Promise<Business[]> {
  const { client } = await requireCloudUser();
  const { data, error } = await client
    .from('businesses')
    .select('*')
    .eq('is_active', true)
    .order('created_at', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

export async function createBusiness(input: CreateBusinessInput) {
  const { client } = await requireCloudUser();
  const { data, error } = await client.rpc('create_business', {
    p_name: input.name.trim(),
    p_currency_code: input.currencyCode,
    p_default_location_name: input.defaultLocationName?.trim() || 'Main Location',
    p_legal_name: input.legalName?.trim() || null,
  });

  if (error) throw error;
  const created = data?.[0];
  if (!created) throw new Error('Business onboarding completed without returning its IDs.');

  return created;
}

export async function listBusinessProducts(businessId: string): Promise<Product[]> {
  const { client } = await requireCloudUser();
  const { data, error } = await client
    .from('products')
    .select('*')
    .eq('business_id', businessId)
    .eq('is_active', true)
    .order('name', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

export async function listMeasurementUnits(businessId: string): Promise<MeasurementUnit[]> {
  const { client } = await requireCloudUser();
  const { data, error } = await client
    .from('measurement_units')
    .select('*')
    .eq('business_id', businessId)
    .eq('is_active', true)
    .order('name', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

export async function createMeasurementUnit(input: {
  businessId: string;
  code: string;
  name: string;
  dimension: string;
}): Promise<MeasurementUnit | null> {
  const queued = await enqueueMeasurementUnit(input);
  if (typeof navigator !== 'undefined' && navigator.onLine) {
    await syncCatalogueOutbox(input.businessId);
    const delivered = await db.syncOperations.get(queued.id!);
    if (delivered?.status === 'synced' && delivered.result) {
      return delivered.result as unknown as MeasurementUnit;
    }
    if (delivered?.status === 'needs_review' || delivered?.status === 'blocked') {
      throw new Error(delivered.lastError || 'Measurement unit creation needs review.');
    }
  }
  return null;
}

export type ProductUnit = Database['public']['Tables']['product_units']['Row'];
export type UnitConversionVersion = Database['public']['Tables']['unit_conversion_versions']['Row'];

export async function listProductUnits(businessId: string, productId: string): Promise<ProductUnit[]> {
  const { client } = await requireCloudUser();
  const { data, error } = await client
    .from('product_units')
    .select('*')
    .eq('business_id', businessId)
    .eq('product_id', productId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export async function listUnitConversionVersions(
  businessId: string,
  productId: string,
): Promise<UnitConversionVersion[]> {
  const { client } = await requireCloudUser();
  const { data, error } = await client
    .from('unit_conversion_versions')
    .select('*')
    .eq('business_id', businessId)
    .eq('product_id', productId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function createBusinessProduct(input: CreateProductInput): Promise<Product> {
  const { client, user } = await requireCloudUser();
  const { data, error } = await client
    .from('products')
    .insert({
      business_id: input.businessId,
      name: input.name.trim(),
      base_unit_id: input.baseUnitId,
      description: input.description?.trim() || null,
      sku: input.sku?.trim() || null,
      barcode: input.barcode?.trim() || null,
      brand: input.brand?.trim() || null,
      category: input.category?.trim() || null,
      supplier_name: input.supplierName?.trim() || null,
      low_stock_threshold: input.lowStockThreshold ?? 0,
      created_by: user.id,
    })
    .select('*')
    .single();

  if (error) throw error;
  return data;
}
