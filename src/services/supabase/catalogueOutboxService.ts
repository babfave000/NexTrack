import { db, type SyncOperation, type SyncOperationStatus } from '../../db/dexie';
import { requireSupabase } from '../../lib/supabase';

export interface QueueProductCreateInput {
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
  dependsOn?: string[];
}

export interface QueueProductUpdateInput {
  businessId: string;
  productId: string;
  expectedRevision: number;
  name: string;
  description?: string | null;
  sku?: string | null;
  barcode?: string | null;
  brand?: string | null;
  category?: string | null;
  supplierName?: string | null;
  lowStockThreshold?: number;
}

export interface QueueMeasurementUnitInput {
  businessId: string;
  code: string;
  name: string;
  dimension: string;
  dependsOn?: string[];
}

export interface QueueProductUnitAttachInput {
  businessId: string;
  productId: string;
  unitId: string;
  isPurchaseUnit: boolean;
  isSalesUnit: boolean;
  dependsOn?: string[];
}

export interface QueueProductUnitRetireInput {
  businessId: string;
  productId: string;
  productUnitId: string;
  dependsOn?: string[];
}

export interface QueueUnitConversionInput {
  businessId: string;
  productId: string;
  fromProductUnitId: string;
  toProductUnitId: string;
  factor: string;
  recordedReason: string;
  dependsOn?: string[];
}

export interface QueueOpeningInventoryLine {
  productId: string;
  quantity: string;
  unitCost: string | null;
  valuationBasis?: 'supplier_invoice' | 'historical_record' | 'owner_estimate' | 'donation' | 'other';
  valuationNote?: string;
}

export interface QueueOpeningInventoryInput {
  businessId: string;
  locationId: string;
  lines: QueueOpeningInventoryLine[];
  dependsOn?: string[];
}

export interface OutboxSyncResult {
  synced: number;
  pending: number;
  blocked: number;
  needsReview: number;
}

function isInventoryDecimal(value: string, allowZero: boolean): boolean {
  if (!/^\d{1,18}(?:\.\d{1,12})?$/.test(value)) return false;
  return allowZero || /[1-9]/.test(value);
}

function createOperationId(): string {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Secure random UUID generation is unavailable in this browser.');
  }
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
  return [hex.slice(0, 4).join(''), hex.slice(4, 6).join(''), hex.slice(6, 8).join(''), hex.slice(8, 10).join(''), hex.slice(10, 16).join('')].join('-');
}

async function enqueueCatalogueOperation(
  input: {
    businessId: string;
    operationType: SyncOperation['operationType'];
    aggregateKey: string;
    payload: SyncOperation['payload'];
    dependsOn?: string[];
  },
): Promise<SyncOperation> {
  const client = requireSupabase();
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session?.user) throw new Error('Sign in before queuing catalogue changes.');
  if (!input.businessId.trim()) throw new Error('A business is required.');
  const dependencies = [...new Set(input.dependsOn ?? [])];
  return db.transaction('rw', db.syncOperations, async () => {
    const existing = dependencies.length
      ? await db.syncOperations.where('operationId').anyOf(dependencies).toArray()
      : [];
    if (existing.length !== dependencies.length) {
      throw new Error('Every dependency must be an operation already saved in this outbox.');
    }
    for (const dependency of existing) {
      if (dependency.actorUserId !== data.session.user.id || dependency.businessId !== input.businessId) {
        throw new Error('Dependencies must belong to this signed-in user and the same business.');
      }
    }
    const actorOperations = await db.syncOperations.where('actorUserId').equals(data.session.user.id).sortBy('enqueueSequence');
    const now = new Date();
    const operation: SyncOperation = {
      operationId: createOperationId(),
      actorUserId: data.session.user.id,
      businessId: input.businessId,
      operationType: input.operationType,
      aggregateKey: input.aggregateKey,
      payload: input.payload,
      dependencyOperationIds: dependencies,
      enqueueSequence: (actorOperations[actorOperations.length - 1]?.enqueueSequence ?? 0) + 1,
      status: 'pending',
      attempts: 0,
      lastError: null,
      result: null,
      createdAt: now,
      updatedAt: now,
      syncedAt: null,
    };
    const id = await db.syncOperations.add(operation);
    return { ...operation, id };
  });
}

function isRetryable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return true;
  const candidate = error as { status?: number; code?: string };
  const status = candidate.status;
  return status === undefined || status === 0 || status === 401 || status === 408 ||
    status === 429 || (typeof status === 'number' && status >= 500) ||
    (typeof candidate.code === 'string' && /^(08|40|53|57)/.test(candidate.code));
}

/**
 * Persist a cloud catalogue operation before attempting network delivery.
 * Operation IDs are stable across retries; dependencies must already exist
 * in this same business outbox, which prevents cycles by construction.
 */
export async function enqueueProductCreate(input: QueueProductCreateInput): Promise<SyncOperation> {
  const client = requireSupabase();
  // getSession reads the persisted session locally, so enqueue remains available offline.
  // The server revalidates the authenticated identity when the operation is delivered.
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session?.user) throw new Error('Sign in to your NexTrack cloud account before queuing catalogue changes.');
  if (!input.businessId.trim() || !input.baseUnitId.trim()) {
    throw new Error('A business and an existing cloud base unit are required.');
  }
  if (!input.name.trim()) throw new Error('Product name is required.');

  const dependencies = [...new Set(input.dependsOn ?? [])];
  return db.transaction('rw', db.syncOperations, async () => {
    const existing = dependencies.length
      ? await db.syncOperations.where('operationId').anyOf(dependencies).toArray()
      : [];
    if (existing.length !== dependencies.length) {
      throw new Error('Every dependency must be an operation already saved in this outbox.');
    }
    for (const dependency of existing) {
      if (dependency.actorUserId !== data.session.user.id) {
        throw new Error('Operation dependencies must belong to the currently signed-in cloud user.');
      }
      if (dependency.businessId !== input.businessId) {
        throw new Error('Cross-business operation dependencies are not allowed.');
      }
    }

    const actorOperations = await db.syncOperations.where('actorUserId').equals(data.session.user.id).sortBy('enqueueSequence');
    const latest = actorOperations[actorOperations.length - 1];
    const now = new Date();
    const operation: SyncOperation = {
      operationId: createOperationId(),
      actorUserId: data.session.user.id,
      businessId: input.businessId,
      operationType: 'catalogue.product.create',
      aggregateKey: `product:create:${input.businessId}:${input.sku?.trim().toLowerCase() || input.name.trim().toLowerCase()}`,
      payload: {
        name: input.name.trim(),
        baseUnitId: input.baseUnitId,
        description: input.description?.trim() || null,
        sku: input.sku?.trim() || null,
        barcode: input.barcode?.trim() || null,
        brand: input.brand?.trim() || null,
        category: input.category?.trim() || null,
        supplierName: input.supplierName?.trim() || null,
        lowStockThreshold: input.lowStockThreshold ?? 0,
      },
      dependencyOperationIds: dependencies,
      enqueueSequence: (latest?.enqueueSequence ?? 0) + 1,
      status: 'pending',
      attempts: 0,
      lastError: null,
      result: null,
      createdAt: now,
      updatedAt: now,
      syncedAt: null,
    };
    const id = await db.syncOperations.add(operation);
    return { ...operation, id };
  });
}

/**
 * Queue an edit against the exact product revision the user reviewed.
 * A new operation UUID is generated for every explicit save.
 */
export async function enqueueProductUpdate(input: QueueProductUpdateInput): Promise<SyncOperation> {
  const client = requireSupabase();
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session?.user) throw new Error('Sign in before queuing catalogue changes.');
  if (!input.businessId.trim() || !input.productId.trim() || input.expectedRevision < 1) {
    throw new Error('A business, product and valid expected revision are required.');
  }
  if (!input.name.trim()) throw new Error('Product name is required.');
  const actorUserId = data.session.user.id;
  const now = new Date();
  return db.transaction('rw', db.syncOperations, async () => {
    const latest = await db.syncOperations.where('actorUserId').equals(actorUserId).sortBy('enqueueSequence');
    const operation: SyncOperation = {
      operationId: createOperationId(),
      actorUserId,
      businessId: input.businessId,
      operationType: 'catalogue.product.update',
      aggregateKey: `product:${input.businessId}:${input.productId}`,
      payload: {
        productId: input.productId,
        expectedRevision: input.expectedRevision,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        sku: input.sku?.trim() || null,
        barcode: input.barcode?.trim() || null,
        brand: input.brand?.trim() || null,
        category: input.category?.trim() || null,
        supplierName: input.supplierName?.trim() || null,
        lowStockThreshold: input.lowStockThreshold ?? 0,
      },
      dependencyOperationIds: [],
      enqueueSequence: (latest[latest.length - 1]?.enqueueSequence ?? 0) + 1,
      status: 'pending',
      attempts: 0,
      lastError: null,
      result: null,
      createdAt: now,
      updatedAt: now,
      syncedAt: null,
    };
    const id = await db.syncOperations.add(operation);
    return { ...operation, id };
  });
}

export async function enqueueMeasurementUnit(input: QueueMeasurementUnitInput): Promise<SyncOperation> {
  if (!input.code.trim() || !input.name.trim() || !input.dimension.trim()) {
    throw new Error('Unit code, name and dimension are required.');
  }
  return enqueueCatalogueOperation({
    businessId: input.businessId,
    operationType: 'catalogue.measurement_unit.create',
    aggregateKey: `measurement-unit:${input.businessId}:${input.code.trim().toUpperCase()}`,
    payload: {
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      dimension: input.dimension.trim().toLowerCase(),
    },
    dependsOn: input.dependsOn,
  });
}

export async function enqueueProductUnitAttach(input: QueueProductUnitAttachInput): Promise<SyncOperation> {
  if (!input.productId.trim() || !input.unitId.trim() || (!input.isPurchaseUnit && !input.isSalesUnit)) {
    throw new Error('Product, unit and at least one unit role are required.');
  }
  return enqueueCatalogueOperation({
    businessId: input.businessId,
    operationType: 'catalogue.product_unit.attach',
    aggregateKey: `product-units:${input.businessId}:${input.productId}`,
    payload: {
      productId: input.productId,
      unitId: input.unitId,
      isPurchaseUnit: input.isPurchaseUnit,
      isSalesUnit: input.isSalesUnit,
    },
    dependsOn: input.dependsOn,
  });
}

export async function enqueueProductUnitRetire(input: QueueProductUnitRetireInput): Promise<SyncOperation> {
  if (!input.productId.trim() || !input.productUnitId.trim()) {
    throw new Error('Product and product-unit IDs are required.');
  }
  return enqueueCatalogueOperation({
    businessId: input.businessId,
    operationType: 'catalogue.product_unit.retire',
    aggregateKey: `product-units:${input.businessId}:${input.productId}`,
    payload: { productId: input.productId, productUnitId: input.productUnitId },
    dependsOn: input.dependsOn,
  });
}

export async function enqueueUnitConversion(input: QueueUnitConversionInput): Promise<SyncOperation> {
  const factor = input.factor.trim();
  if (!input.productId.trim() || !input.fromProductUnitId.trim() || !input.toProductUnitId.trim()
      || input.fromProductUnitId === input.toProductUnitId || !/^\d+(?:\.\d{1,12})?$/.test(factor)
      || Number(factor) <= 0 || input.recordedReason.trim().length < 3) {
    throw new Error('Enter two different product units, a positive factor (up to 12 decimal places), and a reason.');
  }
  return enqueueCatalogueOperation({
    businessId: input.businessId,
    operationType: 'catalogue.unit_conversion.create',
    aggregateKey: `unit-conversion:${input.businessId}:${input.productId}:${input.fromProductUnitId}:${input.toProductUnitId}`,
    payload: {
      productId: input.productId,
      fromProductUnitId: input.fromProductUnitId,
      toProductUnitId: input.toProductUnitId,
      factor,
      recordedReason: input.recordedReason.trim(),
    },
    dependsOn: input.dependsOn,
  });
}

/**
 * Persist opening inventory before attempting delivery. The exact JSON payload
 * and operation UUID remain in IndexedDB until the server accepts the operation.
 */
export async function enqueueOpeningInventory(input: QueueOpeningInventoryInput): Promise<SyncOperation> {
  if (!input.businessId.trim() || !input.locationId.trim() || input.lines.length === 0) {
    throw new Error('Business, location and at least one opening line are required.');
  }
  if (input.lines.length > 500) throw new Error('An opening inventory submission cannot exceed 500 product lines.');
  const seen = new Set<string>();
  for (const line of input.lines) {
    if (!line.productId.trim() || seen.has(line.productId)) {
      throw new Error('Each product may appear only once in an opening inventory submission.');
    }
    seen.add(line.productId);
    if (!isInventoryDecimal(line.quantity, false)) {
      throw new Error('Opening quantities must be positive decimals with up to 12 decimal places.');
    }
    if (line.unitCost !== null && (
      !isInventoryDecimal(line.unitCost, true) ||
      !line.valuationBasis ||
      !line.valuationNote?.trim()
    )) {
      throw new Error('Valued stock requires a valid unit cost, valuation basis and note.');
    }
  }
  return enqueueCatalogueOperation({
    businessId: input.businessId,
    operationType: 'inventory.opening.post',
    aggregateKey: `inventory-opening:${input.businessId}:${input.locationId}`,
    payload: {
      locationId: input.locationId,
      linesJson: JSON.stringify(input.lines.map((line) => ({
        product_id: line.productId,
        quantity: line.quantity,
        unit_cost: line.unitCost,
        ...(line.unitCost === null ? {} : {
          valuation_basis: line.valuationBasis,
          valuation_note: line.valuationNote?.trim(),
        }),
      }))),
    },
    dependsOn: input.dependsOn,
  });
}

/**
 * Deliver queued catalogue operations in persisted order. The database
 * RPC enforces membership, validates the product, and records an idempotent
 * receipt in the same transaction as the product insert.
 */
export async function syncCatalogueOutbox(businessId?: string): Promise<OutboxSyncResult> {
  const client = requireSupabase();
  const { data: authData, error: authError } = await client.auth.getUser();
  if (authError) throw authError;
  if (!authData.user) throw new Error('Sign in before synchronising queued catalogue changes.');

  const actorOperations = await db.syncOperations.where('actorUserId').equals(authData.user.id).sortBy('enqueueSequence');
  const operations = businessId
    ? actorOperations.filter((operation) => operation.businessId === businessId)
    : actorOperations;
  const byOperationId = new Map(operations.map((operation) => [operation.operationId, operation]));
  let synced = 0;

  for (const operation of operations) {
    if (operation.status === 'synced' || operation.status === 'blocked' || operation.status === 'needs_review') {
      continue;
    }

    const dependencies = operation.dependencyOperationIds.map((id) => byOperationId.get(id));
    const missingDependency = dependencies.some((dependency) => !dependency);
    const failedDependency = dependencies.some((dependency) =>
      dependency?.status === 'blocked' || dependency?.status === 'needs_review'
    );
    if (missingDependency || failedDependency) {
      await db.syncOperations.update(operation.id!, {
        status: 'blocked',
        lastError: missingDependency
          ? 'A required earlier operation is missing from this device outbox.'
          : 'A required earlier operation needs review and has not been accepted.',
        updatedAt: new Date(),
      });
      operation.status = 'blocked';
      continue;
    }
    if (dependencies.some((dependency) => dependency?.status !== 'synced')) continue;

    const now = new Date();
    await db.syncOperations.update(operation.id!, {
      status: 'syncing',
      attempts: operation.attempts + 1,
      lastError: null,
      updatedAt: now,
    });

    try {
      const payload = operation.payload;
      const rpcArgs = {
        p_operation_id: operation.operationId,
        p_business_id: operation.businessId,
      };
      const response = operation.operationType === 'catalogue.product.create'
        ? await client.rpc('create_catalogue_product_idempotent', {
            ...rpcArgs,
            p_name: String(payload.name),
            p_base_unit_id: String(payload.baseUnitId),
            p_description: payload.description === null ? null : String(payload.description ?? ''),
            p_sku: payload.sku === null ? null : String(payload.sku ?? ''),
            p_barcode: payload.barcode === null ? null : String(payload.barcode ?? ''),
            p_brand: payload.brand === null ? null : String(payload.brand ?? ''),
            p_category: payload.category === null ? null : String(payload.category ?? ''),
            p_supplier_name: payload.supplierName === null ? null : String(payload.supplierName ?? ''),
            p_low_stock_threshold: Number(payload.lowStockThreshold ?? 0),
            p_dependency_operation_ids: operation.dependencyOperationIds,
          })
        : operation.operationType === 'catalogue.product.update'
          ? await client.rpc('update_catalogue_product_idempotent', {
              ...rpcArgs,
              p_product_id: String(payload.productId),
              p_expected_revision: Number(payload.expectedRevision),
              p_name: String(payload.name),
              p_description: payload.description === null ? null : String(payload.description ?? ''),
              p_sku: payload.sku === null ? null : String(payload.sku ?? ''),
              p_barcode: payload.barcode === null ? null : String(payload.barcode ?? ''),
              p_brand: payload.brand === null ? null : String(payload.brand ?? ''),
              p_category: payload.category === null ? null : String(payload.category ?? ''),
              p_supplier_name: payload.supplierName === null ? null : String(payload.supplierName ?? ''),
              p_low_stock_threshold: Number(payload.lowStockThreshold ?? 0),
            })
          : operation.operationType === 'catalogue.measurement_unit.create'
            ? await client.rpc('create_measurement_unit_idempotent', {
                ...rpcArgs,
                p_code: String(payload.code),
                p_name: String(payload.name),
                p_dimension: String(payload.dimension),
                p_dependency_operation_ids: operation.dependencyOperationIds,
              })
            : operation.operationType === 'catalogue.product_unit.attach'
              ? await client.rpc('attach_product_unit_idempotent', {
                  ...rpcArgs,
                  p_product_id: String(payload.productId),
                  p_unit_id: String(payload.unitId),
                  p_is_purchase_unit: Boolean(payload.isPurchaseUnit),
                  p_is_sales_unit: Boolean(payload.isSalesUnit),
                  p_dependency_operation_ids: operation.dependencyOperationIds,
                })
              : operation.operationType === 'catalogue.product_unit.retire'
                ? await client.rpc('retire_product_unit_idempotent', {
                    ...rpcArgs,
                    p_product_id: String(payload.productId),
                    p_product_unit_id: String(payload.productUnitId),
                    p_dependency_operation_ids: operation.dependencyOperationIds,
                  })
                : operation.operationType === 'catalogue.unit_conversion.create'
                  ? await client.rpc('create_unit_conversion_version_idempotent', {
                      ...rpcArgs,
                      p_product_id: String(payload.productId),
                      p_from_product_unit_id: String(payload.fromProductUnitId),
                      p_to_product_unit_id: String(payload.toProductUnitId),
                      p_factor: String(payload.factor),
                      p_recorded_reason: String(payload.recordedReason),
                      p_dependency_operation_ids: operation.dependencyOperationIds,
                    })
                  : operation.operationType === 'inventory.opening.post'
                    ? await client.rpc('post_inventory_opening_idempotent', {
                        ...rpcArgs,
                        p_location_id: String(payload.locationId),
                        p_lines: JSON.parse(String(payload.linesJson)) as unknown as import('../../types/supabase').Json,
                      })
                    : null;
      if (!response) throw new Error(`Unsupported queued operation: ${operation.operationType}`);
      const { data, error } = response;
      if (error) throw error;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('The server returned an invalid operation receipt.');
      }

      await db.syncOperations.update(operation.id!, {
        status: 'synced',
        result: data as Record<string, unknown>,
        syncedAt: new Date(),
        updatedAt: new Date(),
        lastError: null,
      });
      operation.status = 'synced';
      synced += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Catalogue sync failed.';
      const errorCode = error && typeof error === 'object' ? (error as { code?: string }).code : undefined;
      const retryable = errorCode !== '40001' && isRetryable(error);
      const nextStatus: SyncOperationStatus = retryable ? 'pending' : 'needs_review';
      await db.syncOperations.update(operation.id!, {
        status: nextStatus,
        lastError: message,
        updatedAt: new Date(),
      });
      operation.status = nextStatus;
      if (retryable) break;
    }
  }

  const finalOperations = businessId
    ? actorOperations.filter((operation) => operation.businessId === businessId)
    : await db.syncOperations.where('actorUserId').equals(authData.user.id).toArray();
  return {
    synced,
    pending: finalOperations.filter((item) => item.status === 'pending' || item.status === 'syncing').length,
    blocked: finalOperations.filter((item) => item.status === 'blocked').length,
    needsReview: finalOperations.filter((item) => item.status === 'needs_review').length,
  };
}
