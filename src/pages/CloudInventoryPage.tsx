import { useCallback, useEffect, useMemo, useState } from 'react';
import { listMeasurementUnits } from '../services/supabase/businessService';
import { syncCatalogueOutbox } from '../services/supabase/catalogueOutboxService';
import {
  hasOpeningInventory,
  hasPendingOpeningInventory,
  listInventoryBalances,
  listInventoryBusinesses,
  listInventoryLocations,
  listInventoryProducts,
  postOpeningInventory,
  type OpeningInventoryLine,
} from '../services/supabase/inventoryService';
import type { Database } from '../types/supabase';

type Business = Database['public']['Tables']['businesses']['Row'];
type Location = Database['public']['Tables']['business_locations']['Row'];
type Product = Database['public']['Tables']['products']['Row'];
type Balance = Database['public']['Views']['inventory_balance_summary']['Row'];

const blankLine = (): OpeningInventoryLine => ({
  productId: '',
  quantity: '',
  unitCost: null,
  valuationBasis: 'owner_estimate',
  valuationNote: '',
});

const money = (value: number, currency: string) => new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency,
  maximumFractionDigits: 2,
}).format(value);

export default function CloudInventoryPage() {
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [locations, setLocations] = useState<Location[]>([]);
  const [locationId, setLocationId] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [unitLabels, setUnitLabels] = useState<Map<string, string>>(new Map());
  const [balances, setBalances] = useState<Balance[]>([]);
  const [openingPosted, setOpeningPosted] = useState(false);
  const [openingQueued, setOpeningQueued] = useState(false);
  const [lines, setLines] = useState<OpeningInventoryLine[]>([blankLine()]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const selectedBusiness = useMemo(
    () => businesses.find((business) => business.id === businessId) ?? null,
    [businesses, businessId],
  );
  const defaultLocation = locations.find((location) => location.is_default && location.is_active) ?? null;
  const productById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);

  const loadBusinesses = useCallback(async () => {
    const rows = await listInventoryBusinesses();
    setBusinesses(rows);
    setBusinessId((current) => current && rows.some((row) => row.id === current) ? current : rows[0]?.id ?? '');
  }, []);

  const loadWorkspace = useCallback(async (id: string) => {
    if (!id) {
      setLocations([]);
      setProducts([]);
      setUnitLabels(new Map());
      setBalances([]);
      setLocationId('');
      setOpeningPosted(false);
      setOpeningQueued(false);
      return;
    }
    const [locationRows, productRows, unitRows] = await Promise.all([
      listInventoryLocations(id),
      listInventoryProducts(id),
      listMeasurementUnits(id),
    ]);
    setLocations(locationRows);
    setProducts(productRows);
    setUnitLabels(new Map(unitRows.map((unit) => [unit.id, unit.name + ' (' + unit.code + ')'])));
    const activeDefault = locationRows.find((location) => location.is_default && location.is_active);
    setLocationId(activeDefault?.id ?? '');
    if (activeDefault) {
      const [balanceRows, posted, queued] = await Promise.all([
        listInventoryBalances(id, activeDefault.id),
        hasOpeningInventory(id, activeDefault.id),
        hasPendingOpeningInventory(id, activeDefault.id),
      ]);
      setBalances(balanceRows);
      setOpeningPosted(posted);
      setOpeningQueued(queued);
    } else {
      setBalances([]);
      setOpeningPosted(false);
      setOpeningQueued(false);
    }
  }, []);

  useEffect(() => {
    void loadBusinesses().catch((cause) => setError(cause instanceof Error ? cause.message : 'Unable to load businesses.'))
      .finally(() => setLoading(false));
  }, [loadBusinesses]);

  useEffect(() => {
    void loadWorkspace(businessId).catch((cause) => setError(cause instanceof Error ? cause.message : 'Unable to load inventory.'));
  }, [businessId, loadWorkspace]);

  useEffect(() => {
    if (!businessId) return;
    const syncPending = () => {
      void syncCatalogueOutbox(businessId)
        .then(() => loadWorkspace(businessId))
        .catch((cause) => setError(cause instanceof Error ? cause.message : 'Pending inventory sync could not complete.'));
    };
    if (typeof navigator !== 'undefined' && navigator.onLine) syncPending();
    window.addEventListener('online', syncPending);
    return () => window.removeEventListener('online', syncPending);
  }, [businessId, loadWorkspace]);

  const updateLine = (index: number, patch: Partial<OpeningInventoryLine>) => {
    setLines((current) => current.map((line, i) => i === index ? { ...line, ...patch } : line));
  };

  const handlePostOpening = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!businessId || !defaultLocation || openingPosted || openingQueued) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await postOpeningInventory({
        businessId,
        locationId: defaultLocation.id,
        lines,
      });
      await loadWorkspace(businessId);
      if (result.status === 'synced') {
        setLines([blankLine()]);
        setNotice(`Opening inventory posted successfully. Reference: ${String(result.result?.opening_id ?? 'recorded')}`);
      } else if (result.status === 'pending') {
        setOpeningQueued(true);
        setNotice('Opening inventory is safely saved on this device and waiting to sync. Do not submit it again.');
      } else {
        setOpeningQueued(true);
        setError(result.message ?? 'This opening operation needs attention before it can be delivered.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Opening inventory could not be posted.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="mx-auto max-w-6xl px-4 py-10 text-sm text-gray-500">Loading cloud inventory…</div>;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">Supabase inventory foundation</p>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Cloud inventory</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          Opening submissions are saved to a durable device outbox before delivery. If connectivity drops after business and product data have loaded, the same operation is retried with its original ID; balances update only after the server accepts it. Initial catalogue discovery and balance refresh still require connectivity.
        </p>
      </div>

      {error && <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
      {notice && <div role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

      <section className="mb-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-medium text-gray-700">
            Business
            <select value={businessId} onChange={(event) => setBusinessId(event.target.value)} className="rounded-lg border border-gray-300 px-3 py-2">
              <option value="">Select a business</option>
              {businesses.map((business) => <option key={business.id} value={business.id}>{business.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium text-gray-700">
            Inventory location
            <select value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled className="rounded-lg border border-gray-300 bg-gray-50 px-3 py-2">
              {defaultLocation ? <option value={defaultLocation.id}>{defaultLocation.name} · Default</option> : <option value="">No active default location</option>}
            </select>
          </label>
        </div>
        {selectedBusiness && <p className="mt-3 text-xs text-gray-500">Currency: {selectedBusiness.currency_code}. Stock quantities are recorded in each product’s base unit.</p>}
      </section>

      {!businessId ? (
        <section className="rounded-xl border border-dashed border-gray-300 bg-white p-8 text-center">
          <h2 className="font-semibold text-gray-900">No cloud business found</h2>
          <p className="mt-2 text-sm text-gray-600">Create a business and add products in Cloud Catalogue before opening inventory.</p>
          <a href="/cloud-catalogue" className="mt-4 inline-block text-sm font-semibold text-emerald-700 underline">Open Cloud Catalogue</a>
        </section>
      ) : !defaultLocation ? (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">This business has no active default location. Inventory opening is blocked until its location configuration is repaired.</div>
      ) : (
        <>
          <section className="mb-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold text-gray-900">Opening inventory</h2>
                <p className="mt-1 text-sm text-gray-500">This is a one-time opening balance for the active default location.</p>
              </div>
              {openingPosted && <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">Already posted</span>}
            </div>
            {openingPosted ? (
              <p className="rounded-lg bg-gray-50 p-4 text-sm text-gray-700">Opening inventory has already been posted for this location. Corrections must be made through separate audited inventory adjustment operations, not by posting another opening balance.</p>
            ) : openingQueued ? (
              <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <p>An opening inventory operation is already saved on this device. It will not be submitted a second time.</p>
                <button type="button" disabled={busy} onClick={async () => {
                  setBusy(true); setError('');
                  try { await syncCatalogueOutbox(businessId); await loadWorkspace(businessId); }
                  catch (cause) { setError(cause instanceof Error ? cause.message : 'Sync could not complete.'); }
                  finally { setBusy(false); }
                }} className="rounded-lg border border-amber-300 bg-white px-4 py-2 font-semibold disabled:opacity-50">{busy ? 'Checking sync…' : 'Retry pending sync'}</button>
              </div>
            ) : !products.length ? (
              <p className="rounded-lg bg-amber-50 p-4 text-sm text-amber-800">Add products in Cloud Catalogue before posting opening inventory.</p>
            ) : (
              <form onSubmit={handlePostOpening} className="space-y-4">
                {lines.map((line, index) => {
                  const selectedProduct = productById.get(line.productId);
                  return (
                    <div key={index} className="rounded-lg border border-gray-200 p-3">
                      <div className="mb-3 flex items-center justify-between">
                        <p className="text-sm font-semibold text-gray-800">Product line {index + 1}</p>
                        {lines.length > 1 && <button type="button" onClick={() => setLines((current) => current.filter((_, i) => i !== index))} className="text-xs text-red-700 underline">Remove</button>}
                      </div>
                      <div className="grid gap-3 md:grid-cols-2">
                        <label className="grid gap-1 text-xs font-medium text-gray-600 md:col-span-2">
                          Product
                          <select required value={line.productId} onChange={(event) => updateLine(index, { productId: event.target.value })} className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
                            <option value="">Select product</option>
                            {products.map((product) => <option key={product.id} value={product.id}>{product.name}{product.sku ? ` · ${product.sku}` : ''}</option>)}
                          </select>
                          {selectedProduct && <span className="font-normal">Base unit: {unitLabels.get(selectedProduct.base_unit_id) ?? 'Unknown unit'}</span>}
                        </label>
                        <label className="grid gap-1 text-xs font-medium text-gray-600">
                          Opening quantity (base units)
                          <input required inputMode="decimal" value={line.quantity} onChange={(event) => updateLine(index, { quantity: event.target.value })} placeholder="e.g. 120" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                        </label>
                        <label className="grid gap-1 text-xs font-medium text-gray-600">
                          Unit cost (leave blank if unknown)
                          <input inputMode="decimal" value={line.unitCost ?? ''} onChange={(event) => updateLine(index, { unitCost: event.target.value.trim() ? event.target.value : null })} placeholder="e.g. 2500.00" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                        </label>
                        {line.unitCost !== null && (
                          <>
                            <label className="grid gap-1 text-xs font-medium text-gray-600">
                              Valuation basis
                              <select value={line.valuationBasis ?? 'owner_estimate'} onChange={(event) => updateLine(index, { valuationBasis: event.target.value as OpeningInventoryLine['valuationBasis'] })} className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
                                <option value="supplier_invoice">Supplier invoice</option>
                                <option value="historical_record">Historical record</option>
                                <option value="owner_estimate">Owner estimate</option>
                                <option value="donation">Donation</option>
                                <option value="other">Other</option>
                              </select>
                            </label>
                            <label className="grid gap-1 text-xs font-medium text-gray-600">
                              Valuation note
                              <input required value={line.valuationNote ?? ''} onChange={(event) => updateLine(index, { valuationNote: event.target.value })} placeholder="Explain the cost source" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                            </label>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setLines((current) => [...current, blankLine()])} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700">Add product line</button>
                  <button type="submit" disabled={busy || !lines.length || openingQueued} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Posting…' : 'Post opening inventory'}</button>
                </div>
              </form>
            )}
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <div className="mb-4">
              <h2 className="font-semibold text-gray-900">Current stock balances</h2>
              <p className="text-sm text-gray-500">Physical on-hand includes quarantined stock. Unvalued quantities remain separately visible.</p>
            </div>
            {!balances.length ? <p className="rounded-lg bg-gray-50 p-4 text-sm text-gray-600">No inventory movements have been posted for this location.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-left text-sm">
                  <thead className="border-b border-gray-200 text-xs uppercase text-gray-500">
                    <tr><th className="py-2 pr-3">Product</th><th className="py-2 pr-3">Physical</th><th className="py-2 pr-3">Valued</th><th className="py-2 pr-3">Unvalued</th><th className="py-2 pr-3">Quarantined</th><th className="py-2 pr-3">Carrying value</th><th className="py-2">WAC</th></tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {balances.map((balance) => (
                      <tr key={balance.product_id}>
                        <td className="py-3 pr-3 font-medium text-gray-900">{productById.get(balance.product_id)?.name ?? balance.product_id}</td>
                        <td className="py-3 pr-3 tabular-nums">{balance.physical_on_hand_qty}</td>
                        <td className="py-3 pr-3 tabular-nums">{balance.valued_qty}</td>
                        <td className="py-3 pr-3 tabular-nums">{balance.unvalued_qty}</td>
                        <td className="py-3 pr-3 tabular-nums">{balance.quarantined_valued_qty + balance.quarantined_unvalued_qty}</td>
                        <td className="py-3 pr-3 tabular-nums">{money(balance.carrying_value, selectedBusiness?.currency_code ?? 'NGN')}</td>
                        <td className="py-3 tabular-nums">{balance.weighted_average_cost === null ? '—' : money(balance.weighted_average_cost, selectedBusiness?.currency_code ?? 'NGN')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
