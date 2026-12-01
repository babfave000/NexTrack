import { useAuth } from '../../hooks/useAuth';

export default function CloudSyncSettings() {
  const { user, authMode } = useAuth();

  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-gray-900">Cloud sync</h2>
        <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">Not enabled yet</span>
      </div>
      <p className="mt-3 text-sm leading-6 text-gray-700">
        {user && authMode === 'supabase'
          ? 'You are signed in with Supabase. Cross-device data synchronisation is being rebuilt around the Supabase database and a durable offline queue.'
          : 'Sign in with your Supabase account to access cloud-backed business data.'}
      </p>
      <p className="mt-2 text-sm leading-6 text-gray-700">
        Your existing local data remains in this browser. Do not rely on cloud backup or cross-device sync until this feature is marked as available.
      </p>
    </section>
  );
}
