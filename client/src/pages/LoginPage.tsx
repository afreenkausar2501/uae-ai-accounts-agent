import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { extractErrorMessage } from '../services/api';
import { AlertBanner } from '../components/ui';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(email, password);
      navigate('/');
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-navy-950 via-navy-900 to-teal-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
        <div className="bg-navy-900 px-6 py-6 text-white">
          <div className="flex items-center gap-2 text-teal-300 text-xs font-semibold uppercase tracking-wider mb-1">
            <ShieldCheck className="w-4 h-4" />
            United Arab Emirates
          </div>
          <h1 className="text-xl font-bold">UAE AI Accounts Department Agent</h1>
          <p className="text-xs text-navy-200 mt-1">Administrator Portal — VAT, Corporate Tax & Compliance</p>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Administrator Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@uaeaccounts.ae"
              className="w-full px-3 py-2.5 rounded-lg border border-slate-300 text-sm focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full px-3 py-2.5 rounded-lg border border-slate-300 text-sm focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold flex items-center justify-center gap-2 transition disabled:opacity-60"
          >
            <Lock className="w-4 h-4" />
            {loading ? 'Signing in...' : 'Sign In to Admin Workspace'}
          </button>

          <p className="text-[11px] text-slate-500 text-center pt-2">
            Protected by JWT authentication. External FTA filings and stamps require explicit administrator approval.
          </p>
        </form>
      </div>
    </div>
  );
};
