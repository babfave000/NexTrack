import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createBusiness,
  createMeasurementUnit,
  listBusinessProducts,
  listMeasurementUnits,
  listMyBusinesses,
  listProductUnits,
  listUnitConversionVersions,
} from '../services/supabase/businessService';
import {
  enqueueProductCreate,
  enqueueProductUpdate,
  enqueueProductUnitAttach,
  enqueueProductUnitRetire,
  enqueueUnitConversion,
  syncCatalogueOutbox,
} from '../services/supabase/catalogueOutboxService';
import { db, type SyncOperation } from '../db/dexie';
import { useAuth } from '../hooks/useAuth';
import type { Database } from '../types/supabase';

type Business = Database['public']['Tables']['businesses']['Row'];
type Product = Database['public']['Tables']['products']['Row'];
type MeasurementUnit = Database['public']['Tables']['measurement_units']['Row'];
type ProductUnit = Database['public']['Tables']['product_units']['Row'];
type UnitConversionVersion = Database['public']['Tables']['unit_conversion_versions']['Row'];

export default function CloudCataloguePage() {
  const { user } = useAuth();
  const actorUserId = user?.uuid ?? '';
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [selectedBusinessId, setSelectedBusinessId] = useState('');
  const [units, setUnits] = useState<MeasurementUnit[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [managingProduct, setManagingProduct] = useState<Product | null>(null);
  const [productUnits, setProductUnits] = useState<ProductUnit[]>([]);
  const [conversionVersions, setConversionVersions] = useState<UnitConversionVersion[]>([]);
  const [attachUnitId, setAttachUnitId] = useState('');
  const [attachPurchase, setAttachPurchase] = useState(true);
  const [attachSales, setAttachSales] = useState(true);
  const [conversionFromId, setConversionFromId] = useState('');
  const [conversionToId, setConversionToId] = useState('');
  const [conversionFactor, setConversionFactor] = useState('1');
  const [conversionReason, setConversionReason] = useState('Initial conversion');
  const [outbox, setOutbox] = useState<SyncOperation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [businessName, setBusinessName] = useState('');
  const [currencyCode, setCurrencyCode] = useState('NGN');
  const [locationName, setLocationName] = useState('Main Location');
  const [unitCode, setUnitCode] = useState('EA');
  const [unitName, setUnitName] = useState('Each');
  const [unitDimension, setUnitDimension] = useState('count');
  const [productName, setProductName] = useState('');
  const [productSku, setProductSku] = useState('');
  const [productDescription, setProductDescription] = useState('');
  const [baseUnitId, setBaseUnitId] = useState('');
  const [lowStockThreshold, setLowStockThreshold] = useState('0');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editName, setEditName] = useState('');
  const [editSku, setEditSku] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editBarcode, setEditBarcode] = useState('');
  const [editBrand, setEditBrand] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editSupplier, setEditSupplier] = useState('');
  const [editLowStockThreshold, setEditLowStockThreshold] = useState('0');

  const selectedBusiness = useMemo(
    () => businesses.find((business) => business.id === selectedBusinessId) ?? null,
    [businesses, selectedBusinessId],
  );

  const loadOutbox = useCallback(async () => {
    if (!actorUserId) {
      setOutbox([]);
      return;
    }
    const rows = await db.syncOperations.where('actorUserId').equals(actorUserId).toArray();
    setOutbox(rows.sort((a, b) => b.enqueueSequence - a.enqueueSequence));
  }, [actorUserId]);

  const loadBusinessList = useCallback(async () => {
    const rows = await listMyBusinesses();
    setBusinesses(rows);
    setSelectedBusinessId((current) =>
      current && rows.some((business) => business.id === current) ? current : rows[0]?.id ?? '',
    );
  }, []);

  const loadSelectedBusiness = useCallback(async (businessId: string) => {
    if (!businessId) {
      setUnits([]);
      setProducts([]);
      return;
    }
    const [unitRows, productRows] = await Promise.all([
      listMeasurementUnits(businessId),
      listBusinessProducts(businessId),
    ]);
    setUnits(unitRows);
    setProducts(productRows);
    setBaseUnitId((current) => current && unitRows.some((unit) => unit.id === current)
      ? current
      : unitRows[0]?.id ?? '');
  }, []);

  const refresh = useCallback(async () => {
    setError('');
    try {
      await loadBusinessList();
      await loadOutbox();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load cloud catalogue.');
    } finally {
      setLoading(false);
    }
  }, [loadBusinessList, loadOutbox]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    void loadSelectedBusiness(selectedBusinessId).catch((cause) => {
      setError(cause instanceof Error ? cause.message : 'Unable to load the selected business.');
    });
  }, [loadSelectedBusiness, selectedBusinessId]);

  const handleCreateBusiness = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const created = await createBusiness({
        name: businessName,
        currencyCode,
        defaultLocationName: locationName,
      });
      setBusinessName('');
      await loadBusinessList();
      setSelectedBusinessId(created.business_id);
      setNotice('Business and its default location were created in one database transaction.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Business creation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateUnit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedBusinessId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const unit = await createMeasurementUnit({
        businessId: selectedBusinessId,
        code: unitCode,
        name: unitName,
        dimension: unitDimension,
      });
      await loadOutbox();
      if (unit) {
        setUnits((current) => [...current, unit].sort((a, b) => a.name.localeCompare(b.name)));
        setBaseUnitId(unit.id);
        setNotice('Measurement unit created and accepted by Supabase.');
      } else {
        setNotice('Measurement unit saved to the device outbox. It will become available after Supabase accepts it.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unit creation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleQueueProduct = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedBusinessId || !baseUnitId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const queued = await enqueueProductCreate({
        businessId: selectedBusinessId,
        name: productName,
        baseUnitId,
        sku: productSku || null,
        description: productDescription || null,
        lowStockThreshold: Number(lowStockThreshold),
      });
      setProductName('');
      setProductSku('');
      setProductDescription('');
      await loadOutbox();
      if (navigator.onLine) {
        await syncCatalogueOutbox(selectedBusinessId);
        const delivered = await db.syncOperations.get(queued.id!);
        await Promise.all([loadSelectedBusiness(selectedBusinessId), loadOutbox()]);
        if (delivered?.status === 'synced') {
          setNotice('Product accepted by Supabase. The outbox will safely replay the same operation if a response is lost.');
        } else if (delivered?.status === 'needs_review' || delivered?.status === 'blocked') {
          setError(delivered.lastError || 'This operation needs review before it can be delivered.');
        } else {
          setNotice(`Operation ${queued.operationId} is saved locally and awaiting delivery.`);
        }
      } else {
        setNotice('Product operation saved on this device. It will remain queued until you are online.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to queue product.');
      await loadOutbox();
    } finally {
      setBusy(false);
    }
  };

  const beginProductEdit = (product: Product) => {
    setEditingProduct(product);
    setEditName(product.name);
    setEditSku(product.sku ?? '');
    setEditDescription(product.description ?? '');
    setEditBarcode(product.barcode ?? '');
    setEditBrand(product.brand ?? '');
    setEditCategory(product.category ?? '');
    setEditSupplier(product.supplier_name ?? '');
    setEditLowStockThreshold(String(product.low_stock_threshold));
    setError('');
    setNotice(`Editing revision ${product.revision}. If someone saves a newer revision first, this edit will be rejected for review.`);
  };

  const cancelProductEdit = () => {
    setEditingProduct(null);
    setNotice('');
  };

  const handleSaveProductEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingProduct || !selectedBusinessId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const queued = await enqueueProductUpdate({
        businessId: selectedBusinessId,
        productId: editingProduct.id,
        expectedRevision: editingProduct.revision,
        name: editName,
        sku: editSku || null,
        description: editDescription || null,
        barcode: editBarcode || null,
        brand: editBrand || null,
        category: editCategory || null,
        supplierName: editSupplier || null,
        lowStockThreshold: Number(editLowStockThreshold),
      });
      await loadOutbox();
      if (navigator.onLine) {
        await syncCatalogueOutbox(selectedBusinessId);
        const delivered = await db.syncOperations.get(queued.id!);
        await Promise.all([loadSelectedBusiness(selectedBusinessId), loadOutbox()]);
        if (delivered?.status === 'synced') {
          setEditingProduct(null);
          setNotice('Product updated. The database accepted the expected revision and returned the new revision.');
        } else if (delivered?.status === 'needs_review' || delivered?.status === 'blocked') {
          const reason = delivered.lastError || 'This product edit needs review.';
          if (reason.toLowerCase().includes('revision conflict')) {
            setEditingProduct(null);
            setError(`${reason} The latest product data has been refreshed; select Edit again to review the current revision.`);
          } else {
            setError(reason);
          }
        } else {
          setNotice(`Product edit ${queued.operationId} is saved locally and awaiting delivery.`);
        }
      } else {
        setEditingProduct(null);
        setNotice('Product edit saved on this device. It will be checked against the product revision when online. Editing is disabled for this product until that operation is accepted or reviewed.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save product edit.');
      await loadOutbox();
    } finally {
      setBusy(false);
    }
  };

  const loadProductUnitData = async (product: Product) => {
    if (!selectedBusinessId) return;
    const [unitRows, conversionRows] = await Promise.all([
      listProductUnits(selectedBusinessId, product.id),
      listUnitConversionVersions(selectedBusinessId, product.id),
    ]);
    setProductUnits(unitRows);
    setConversionVersions(conversionRows);
    setManagingProduct(product);
    setAttachUnitId('');
    setConversionFromId(unitRows[0]?.id ?? '');
    setConversionToId(unitRows[1]?.id ?? '');
  };

  const handleAttachProductUnit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedBusinessId || !managingProduct || !attachUnitId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const queued = await enqueueProductUnitAttach({
        businessId: selectedBusinessId,
        productId: managingProduct.id,
        unitId: attachUnitId,
        isPurchaseUnit: attachPurchase,
        isSalesUnit: attachSales,
      });
      await loadOutbox();
      if (navigator.onLine) {
        await syncCatalogueOutbox(selectedBusinessId);
        const delivered = await db.syncOperations.get(queued.id!);
        await Promise.all([loadProductUnitData(managingProduct), loadOutbox()]);
        if (delivered?.status === 'synced') setNotice('Product unit attached.');
        else if (delivered?.status === 'needs_review' || delivered?.status === 'blocked') setError(delivered.lastError || 'Unit attachment needs review.');
        else setNotice('Unit attachment is queued and awaiting delivery.');
      } else {
        setNotice('Unit attachment saved locally and awaiting delivery.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to attach product unit.');
      await loadOutbox();
    } finally {
      setBusy(false);
    }
  };

  const handleRetireProductUnit = async (unit: ProductUnit) => {
    if (!selectedBusinessId || !managingProduct) return;
    if (unit.unit_id === managingProduct.base_unit_id) {
      setError('The product base unit cannot be retired.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const queued = await enqueueProductUnitRetire({
        businessId: selectedBusinessId,
        productId: managingProduct.id,
        productUnitId: unit.id,
      });
      await loadOutbox();
      if (navigator.onLine) {
        await syncCatalogueOutbox(selectedBusinessId);
        const delivered = await db.syncOperations.get(queued.id!);
        await Promise.all([loadProductUnitData(managingProduct), loadOutbox()]);
        if (delivered?.status === 'synced') setNotice('Product unit retired. Historical conversions remain preserved.');
        else if (delivered?.status === 'needs_review' || delivered?.status === 'blocked') setError(delivered.lastError || 'Unit retirement needs review.');
        else setNotice('Unit retirement is queued and awaiting delivery.');
      } else {
        setNotice('Unit retirement saved locally and awaiting delivery.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to retire product unit.');
      await loadOutbox();
    } finally {
      setBusy(false);
    }
  };

  const handleCreateConversion = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedBusinessId || !managingProduct || !conversionFromId || !conversionToId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const queued = await enqueueUnitConversion({
        businessId: selectedBusinessId,
        productId: managingProduct.id,
        fromProductUnitId: conversionFromId,
        toProductUnitId: conversionToId,
        factor: conversionFactor,
        recordedReason: conversionReason,
      });
      await loadOutbox();
      if (navigator.onLine) {
        await syncCatalogueOutbox(selectedBusinessId);
        const delivered = await db.syncOperations.get(queued.id!);
        await Promise.all([loadProductUnitData(managingProduct), loadOutbox()]);
        if (delivered?.status === 'synced') setNotice('New immutable conversion version recorded.');
        else if (delivered?.status === 'needs_review' || delivered?.status === 'blocked') setError(delivered.lastError || 'Conversion creation needs review.');
        else setNotice('Conversion version is queued and awaiting delivery.');
      } else {
        setNotice('Conversion version saved locally and awaiting delivery.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to create conversion version.');
      await loadOutbox();
    } finally {
      setBusy(false);
    }
  };

  const handleSync = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (!navigator.onLine) throw new Error('You are offline. Queued operations are safely stored on this device.');
      const result = await syncCatalogueOutbox(selectedBusinessId);
      await Promise.all([
        loadOutbox(),
        loadSelectedBusiness(selectedBusinessId),
        ...(managingProduct ? [
          listProductUnits(selectedBusinessId, managingProduct.id).then(setProductUnits),
          listUnitConversionVersions(selectedBusinessId, managingProduct.id).then(setConversionVersions),
        ] : []),
      ]);
      setNotice(`Sync finished: ${result.synced} accepted, ${result.pending} pending, ${result.blocked} blocked, ${result.needsReview} need review.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sync failed.');
      await loadOutbox();
    } finally {
      setBusy(false);
    }
  }, [loadOutbox, loadSelectedBusiness, selectedBusinessId, managingProduct]);

  useEffect(() => {
    const onOnline = () => { void handleSync(); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [handleSync]);

  const businessOutbox = outbox.filter((operation) => operation.businessId === selectedBusinessId);
  const pendingCount = businessOutbox.filter((operation) =>
    operation.status === 'pending' || operation.status === 'syncing',
  ).length;

  if (loading) {
    return <div className="mx-auto max-w-6xl px-4 py-10 text-sm text-gray-500">Loading cloud catalogue…</div>;
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">Supabase data layer</p>
          <h1 className="mt-1 text-2xl font-bold text-gray-900">Cloud catalogue</h1>
          <p className="mt-1 max-w-2xl text-sm text-gray-600">
            Manage business catalogue records in PostgreSQL. This is separate from the legacy local inventory workspace.
          </p>
        </div>
        <button type="button" onClick={handleSync} disabled={busy || !pendingCount}
          className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
          {busy ? 'Working…' : `Sync queued (${pendingCount})`}
        </button>
      </div>

      {error && <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
      {notice && <div role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

      <section className="mb-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-gray-900">Business workspace</h2>
            <p className="text-sm text-gray-500">Business onboarding creates its owner membership, settings and default location atomically.</p>
          </div>
          {businesses.length > 0 && (
            <select value={selectedBusinessId} onChange={(event) => setSelectedBusinessId(event.target.value)}
              className="min-w-52 rounded-lg border border-gray-300 px-3 py-2 text-sm">
              {businesses.map((business) => <option key={business.id} value={business.id}>{business.name} · {business.currency_code}</option>)}
            </select>
          )}
        </div>
        {selectedBusiness && (
          <div className="mb-4 rounded-lg bg-gray-50 p-3 text-sm text-gray-700">
            <span className="font-medium">{selectedBusiness.name}</span>
            <span className="ml-2 text-gray-500">{selectedBusiness.currency_code} · Cloud business</span>
          </div>
        )}
        <form onSubmit={handleCreateBusiness} className="grid gap-3 md:grid-cols-4">
          <input required value={businessName} onChange={(event) => setBusinessName(event.target.value)}
            placeholder="New business name" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          <select value={currencyCode} onChange={(event) => setCurrencyCode(event.target.value)}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
            <option value="NGN">NGN · Nigerian Naira</option>
            <option value="USD">USD · US Dollar</option>
            <option value="GBP">GBP · Pound Sterling</option>
            <option value="EUR">EUR · Euro</option>
          </select>
          <input value={locationName} onChange={(event) => setLocationName(event.target.value)}
            placeholder="Default location" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          <button disabled={busy || !businessName.trim()} className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            Create business
          </button>
        </form>
      </section>

      {selectedBusinessId && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="font-semibold text-gray-900">Measurement units</h2>
            <p className="mb-4 text-sm text-gray-500">A product needs a base unit before it can be created.</p>
            <div className="mb-4 flex flex-wrap gap-2">
              {units.map((unit) => (
                <button key={unit.id} type="button" onClick={() => setBaseUnitId(unit.id)}
                  className={`rounded-full border px-3 py-1.5 text-xs ${baseUnitId === unit.id ? 'border-emerald-700 bg-emerald-50 text-emerald-800' : 'border-gray-200 text-gray-700'}`}>
                  {unit.name} ({unit.code})
                </button>
              ))}
              {!units.length && <p className="text-sm text-amber-700">No units yet. Create one below.</p>}
            </div>
            <form onSubmit={handleCreateUnit} className="grid gap-3 sm:grid-cols-2">
              <input required value={unitCode} onChange={(event) => setUnitCode(event.target.value)}
                placeholder="Code (EA)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input required value={unitName} onChange={(event) => setUnitName(event.target.value)}
                placeholder="Name (Each)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input required value={unitDimension} onChange={(event) => setUnitDimension(event.target.value)}
                placeholder="Dimension (count)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <button disabled={busy} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-800 disabled:opacity-50">Add unit</button>
            </form>
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="font-semibold text-gray-900">Queue a product</h2>
            <p className="mb-4 text-sm text-gray-500">Saved locally first; delivery is idempotent and retries reuse the same operation ID.</p>
            <form onSubmit={handleQueueProduct} className="grid gap-3">
              <input required value={productName} onChange={(event) => setProductName(event.target.value)}
                placeholder="Product name" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={productSku} onChange={(event) => setProductSku(event.target.value)}
                placeholder="SKU (optional)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <textarea value={productDescription} onChange={(event) => setProductDescription(event.target.value)}
                placeholder="Description (optional)" rows={2} className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <select required value={baseUnitId} onChange={(event) => setBaseUnitId(event.target.value)}
                className="rounded-lg border border-gray-300 px-3 py-2 text-sm" disabled={!units.length}>
                <option value="">Select base unit</option>
                {units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name} ({unit.code})</option>)}
              </select>
              <input type="number" min="0" step="0.001" value={lowStockThreshold}
                onChange={(event) => setLowStockThreshold(event.target.value)}
                placeholder="Low-stock threshold" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <button disabled={busy || !units.length || !baseUnitId}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                Save and sync product
              </button>
            </form>
          </section>
        </div>
      )}

      {editingProduct && (
        <section className="mt-6 rounded-xl border border-emerald-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-semibold text-gray-900">Edit {editingProduct.name}</h2>
              <p className="text-xs text-gray-500">Expected database revision: {editingProduct.revision}. Base unit cannot be changed here.</p>
            </div>
            <button type="button" onClick={cancelProductEdit} disabled={busy}
              className="rounded-md border border-gray-300 px-3 py-1.5 text-xs">Cancel</button>
          </div>
          <form onSubmit={handleSaveProductEdit} className="grid gap-3 sm:grid-cols-2">
            <input required value={editName} onChange={(event) => setEditName(event.target.value)}
              placeholder="Product name" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <input value={editSku} onChange={(event) => setEditSku(event.target.value)}
              placeholder="SKU" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <input value={editBarcode} onChange={(event) => setEditBarcode(event.target.value)}
              placeholder="Barcode" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <input value={editBrand} onChange={(event) => setEditBrand(event.target.value)}
              placeholder="Brand" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <input value={editCategory} onChange={(event) => setEditCategory(event.target.value)}
              placeholder="Category" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <input value={editSupplier} onChange={(event) => setEditSupplier(event.target.value)}
              placeholder="Supplier" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <input type="number" min="0" step="0.001" value={editLowStockThreshold}
              onChange={(event) => setEditLowStockThreshold(event.target.value)}
              placeholder="Low-stock threshold" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <textarea value={editDescription} onChange={(event) => setEditDescription(event.target.value)}
              placeholder="Description" rows={2} className="rounded-lg border border-gray-300 px-3 py-2 text-sm sm:col-span-2" />
            <button disabled={busy || !editName.trim()}
              className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2">
              {busy ? 'Saving…' : 'Save product changes'}
            </button>
          </form>
        </section>
      )}

      {managingProduct && selectedBusinessId && (
        <section className="mt-6 rounded-xl border border-emerald-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold text-gray-900">Units and conversions · {managingProduct.name}</h2>
              <p className="text-xs text-gray-500">Base unit: {units.find((unit) => unit.id === managingProduct.base_unit_id)?.name ?? 'Base unit'} · Conversion factor means destination units per one source unit.</p>
            </div>
            <button type="button" onClick={() => setManagingProduct(null)} disabled={busy}
              className="rounded-md border border-gray-300 px-3 py-1.5 text-xs">Close</button>
          </div>
          <div className="mb-5 space-y-2">
            {productUnits.map((productUnit) => {
              const measurementUnit = units.find((unit) => unit.id === productUnit.unit_id);
              return (
                <div key={productUnit.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 p-3 text-sm">
                  <div>
                    <p className="font-medium text-gray-800">{measurementUnit?.name ?? productUnit.unit_id}</p>
                    <p className="text-xs text-gray-500">
                      {measurementUnit?.code ?? '—'} · {productUnit.unit_id === managingProduct.base_unit_id ? 'Base unit' : 'Additional unit'}
                      {productUnit.is_purchase_unit ? ' · Purchase' : ''}
                      {productUnit.is_sales_unit ? ' · Sales' : ''}
                      {productUnit.retired_at ? ' · Retired' : ''}
                    </p>
                  </div>
                  {productUnit.unit_id !== managingProduct.base_unit_id && !productUnit.retired_at && (
                    <button type="button" onClick={() => void handleRetireProductUnit(productUnit)}
                      disabled={busy} className="rounded-md border border-amber-300 px-3 py-1.5 text-xs text-amber-800 disabled:opacity-50">
                      Retire
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <form onSubmit={handleAttachProductUnit} className="mb-6 grid gap-3 rounded-lg border border-gray-200 p-3 sm:grid-cols-2">
            <h3 className="font-medium text-gray-800 sm:col-span-2">Attach an existing measurement unit</h3>
            <select required value={attachUnitId} onChange={(event) => setAttachUnitId(event.target.value)}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
              <option value="">Choose a unit</option>
              {units.filter((unit) => unit.dimension === units.find((base) => base.id === managingProduct.base_unit_id)?.dimension
                && !productUnits.some((linked) => linked.unit_id === unit.id)
              ).map((unit) => <option key={unit.id} value={unit.id}>{unit.name} ({unit.code})</option>)}
            </select>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={attachPurchase} onChange={(event) => setAttachPurchase(event.target.checked)} /> Purchase</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={attachSales} onChange={(event) => setAttachSales(event.target.checked)} /> Sales</label>
            </div>
            <button disabled={busy || !attachUnitId || (!attachPurchase && !attachSales)}
              className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2">
              Attach unit
            </button>
          </form>
          <form onSubmit={handleCreateConversion} className="mb-6 grid gap-3 rounded-lg border border-gray-200 p-3 sm:grid-cols-2">
            <h3 className="font-medium text-gray-800 sm:col-span-2">Record conversion version</h3>
            <select required value={conversionFromId} onChange={(event) => setConversionFromId(event.target.value)}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
              <option value="">From unit</option>
              {productUnits.filter((unit) => !unit.retired_at).map((unit) => (
                <option key={unit.id} value={unit.id}>{units.find((measure) => measure.id === unit.unit_id)?.name ?? unit.unit_id}</option>
              ))}
            </select>
            <select required value={conversionToId} onChange={(event) => setConversionToId(event.target.value)}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
              <option value="">To unit</option>
              {productUnits.filter((unit) => !unit.retired_at).map((unit) => (
                <option key={unit.id} value={unit.id}>{units.find((measure) => measure.id === unit.unit_id)?.name ?? unit.unit_id}</option>
              ))}
            </select>
            <input required value={conversionFactor} onChange={(event) => setConversionFactor(event.target.value)}
              placeholder="Destination units per source unit (e.g. 12)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <input required value={conversionReason} onChange={(event) => setConversionReason(event.target.value)}
              placeholder="Reason for this conversion version" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <button disabled={busy || !conversionFromId || !conversionToId || conversionFromId === conversionToId}
              className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2">
              Record immutable conversion
            </button>
          </form>
          <div>
            <h3 className="mb-2 font-medium text-gray-800">Conversion history</h3>
            {conversionVersions.length ? (
              <div className="divide-y divide-gray-100">
                {conversionVersions.map((version) => (
                  <div key={version.id} className="py-2 text-sm">
                    <p className="font-medium text-gray-800">
                      {units.find((unit) => unit.id === productUnits.find((linked) => linked.id === version.from_product_unit_id)?.unit_id)?.code ?? 'From'}
                      {' → '}
                      {units.find((unit) => unit.id === productUnits.find((linked) => linked.id === version.to_product_unit_id)?.unit_id)?.code ?? 'To'}
                      {' · v'}{version.version}{' · ×'}{version.factor}
                    </p>
                    <p className="text-xs text-gray-500">{version.recorded_reason} · {new Date(version.created_at).toLocaleString()}</p>
                  </div>
                ))}
              </div>
            ) : <p className="text-sm text-gray-500">No conversion versions recorded yet.</p>}
          </div>
        </section>
      )}

      {selectedBusinessId && (
        <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 font-semibold text-gray-900">Cloud products ({products.length})</h2>
          {products.length ? (
            <div className="divide-y divide-gray-100">
              {products.map((product) => (
                <div key={product.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <div>
                    <p className="font-medium text-gray-900">{product.name}</p>
                    <p className="text-xs text-gray-500">{product.sku || 'No SKU'} · Revision {product.revision}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-gray-500">Base unit: {units.find((unit) => unit.id === product.base_unit_id)?.code ?? '—'}</span>
                    <button type="button" onClick={() => beginProductEdit(product)}
                      disabled={busy || !product.is_active || businessOutbox.some((operation) =>
                        operation.operationType === 'catalogue.product.update' &&
                        operation.payload.productId === product.id &&
                        (operation.status === 'pending' || operation.status === 'syncing')
                      )}
                      className="rounded-md border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 disabled:opacity-50">
                      Edit
                    </button>
                    <button type="button" onClick={() => void loadProductUnitData(product).catch((cause) =>
                      setError(cause instanceof Error ? cause.message : 'Unable to load product units.')
                    )} disabled={busy}
                      className="rounded-md border border-emerald-700 px-3 py-1.5 text-xs font-medium text-emerald-800 disabled:opacity-50">
                      Units
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : <p className="text-sm text-gray-500">No cloud products yet.</p>}
        </section>
      )}

      <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 font-semibold text-gray-900">Device outbox ({businessOutbox.length})</h2>
        {businessOutbox.length ? (
          <div className="divide-y divide-gray-100">
            {businessOutbox.slice(0, 12).map((operation) => (
              <div key={operation.operationId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-gray-800">{String(operation.payload.name ?? operation.operationType)}</p>
                  <p className="text-xs text-gray-500">{operation.operationId} · Attempts: {operation.attempts}</p>
                  {operation.lastError && <p className="mt-1 text-xs text-amber-700">{operation.lastError}</p>}
                </div>
                <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-700">{operation.status.replace('_', ' ')}</span>
              </div>
            ))}
          </div>
        ) : <p className="text-sm text-gray-500">No queued operations for this business.</p>}
      </section>
    </div>
  );
}
