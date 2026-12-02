import { useAuth } from '../../hooks/useAuth';

export default function CloudSyncSettings() {
  const { user, authMode } = useAuth();

  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-gray-900">Cloud sync</h2>
        <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">Partial rollout</span>
      </div>
      <p className="mt-3 text-sm leading-6 text-gray-700">
        {user && authMode === 'supabase'
          ? 'You are signed in with Supabase. Cloud business and catalogue operations are available in the Cloud Catalogue workspace, including a durable product-create outbox. General cross-device sync is not enabled yet.'
          : 'Sign in with your Supabase account to access the Cloud Catalogue workspace.'}
      </p>
      <p className="mt-2 text-sm leading-6 text-gray-700">
        Legacy local inventory, sales, purchasing and reporting data remain in this browser. The catalogue outbox does not synchronise those legacy records or provide a complete cloud backup.
      </p>
    </section>
  );
}
