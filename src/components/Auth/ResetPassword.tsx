import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { requireSupabase } from '../../lib/supabase';

export default function ResetPassword() {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const navigate = useNavigate();

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setSuccess('');

    if (password.length < 8) {
      setError('Your new password must contain at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const { data, error: sessionError } = await requireSupabase().auth.getSession();
      if (sessionError) throw sessionError;
      if (!data.session) {
        throw new Error('This password reset link is invalid or has expired. Request a new one.');
      }

      const { error: updateError } = await requireSupabase().auth.updateUser({ password });
      if (updateError) throw updateError;

      setSuccess('Your password has been updated. You can now sign in with your new password.');
      window.setTimeout(() => navigate('/login', { replace: true }), 1800);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to update your password. Request a new reset link.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-gradient-to-br from-white via-emerald-50 to-white flex items-center justify-center px-4 py-12">
      <section className="w-full max-w-md rounded-3xl border border-gray-100 bg-white p-8 shadow-xl">
        <Link to="/login" className="text-sm font-medium text-emerald-700">← Back to sign in</Link>
        <h1 className="mt-6 text-2xl font-bold text-gray-900">Choose a new password</h1>
        <p className="mt-2 text-sm text-gray-600">Open this page using the password-reset link sent to your email.</p>

        {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {success && <p role="status" className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">{success}</p>}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <label className="block text-sm font-medium text-gray-700">
            New password
            <input type="password" autoComplete="new-password" required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1 w-full rounded-xl border border-gray-300 px-4 py-3" />
          </label>
          <label className="block text-sm font-medium text-gray-700">
            Confirm new password
            <input type="password" autoComplete="new-password" required minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className="mt-1 w-full rounded-xl border border-gray-300 px-4 py-3" />
          </label>
          <button type="submit" disabled={isSubmitting} className="w-full rounded-xl bg-emerald-600 px-4 py-3 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
            {isSubmitting ? 'Updating password…' : 'Update password'}
          </button>
        </form>
      </section>
    </main>
  );
}
