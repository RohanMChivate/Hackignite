import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  Flame,
  Layers,
  LogOut,
  Moon,
  Radio,
  ShieldAlert,
  Siren,
  Sun,
  UserCheck,
} from 'lucide-react';
import { api, createScopedSocket } from './api';
import { CitizenView } from './components/CitizenView';
import { IncidentsView } from './components/IncidentsView';
import { JudgeSimPanel } from './components/JudgeSimPanel';
import { ResponderView } from './components/ResponderView';
import {
  CitizenSosSession,
  DemoAccount,
  IncidentClusterView,
  ResponderAlert,
  SafeJourney,
  TrustedContact,
  UserProfile,
} from './types';

type ActiveTab = 'citizen' | 'responder' | 'incidents' | 'simulator';

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('pg_token'));
  const [user, setUser] = useState<UserProfile | null>(null);
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [directory, setDirectory] = useState<DemoAccount[]>([]);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [session, setSession] = useState<CitizenSosSession | null>(null);
  const [journey, setJourney] = useState<SafeJourney | null>(null);
  const [alerts, setAlerts] = useState<ResponderAlert[]>([]);
  const [incidents, setIncidents] = useState<IncidentClusterView[]>([]);

  const [activeTab, setActiveTab] = useState<ActiveTab>('citizen');
  const [darkMode, setDarkMode] = useState(true);
  const [offlineSimulated, setOfflineSimulated] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Login form state
  const [email, setEmail] = useState('aarav@demo.pulse');
  const [password, setPassword] = useState('demo1234');
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Deduplicate push notifications per incident without suppressing individual SOS alerts
  const notifiedIncidentIdsRef = useRef<Set<string>>(new Set());

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 4500);
  }, []);

  const refreshAll = useCallback(async () => {
    if (!token) return;
    try {
      const [meRes, dirRes, sosRes, jrnRes, alertRes, incRes] = await Promise.all([
        api.getMe(token),
        api.getDirectory(token),
        api.getMyActiveSos(token),
        api.getActiveJourney(token),
        api.getResponderAlerts(token),
        api.getIncidents(token),
      ]);
      setUser(meRes.user);
      setContacts(meRes.trustedContacts);
      setDirectory(dirRes.users);
      setSession(sosRes.session);
      setJourney(jrnRes.journey);
      setAlerts(alertRes.alerts);
      setIncidents(incRes.incidents);
    } catch (err) {
      console.error('Refresh error:', err);
      if ((err as Error).message.includes('token') || (err as Error).message.includes('401')) {
        localStorage.removeItem('pg_token');
        setToken(null);
        setUser(null);
      }
    }
  }, [token]);

  useEffect(() => {
    api
      .getDemoAccounts()
      .then((res) => setDemoAccounts(res.accounts))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!token) return;
    void refreshAll();
    const poll = setInterval(() => {
      if (!offlineSimulated) {
        void refreshAll();
      }
    }, 15000);
    return () => clearInterval(poll);
  }, [token, refreshAll, offlineSimulated]);

  // Realtime Socket.IO connection scoped strictly by JWT
  useEffect(() => {
    if (!token || offlineSimulated) {
      setWsConnected(false);
      return;
    }

    const socket = createScopedSocket(token);
    socket.on('connect', () => setWsConnected(true));
    socket.on('disconnect', () => setWsConnected(false));

    socket.on('sos:updated', (payload: { status?: string; triggerSource?: string }) => {
      if (payload?.status === 'ACTIVE' && payload?.triggerSource === 'JOURNEY_TIMER') {
        showToast('Safe-Journey timer expired — SOS automatically triggered!');
      } else if (payload?.status) {
        showToast(`SOS Status updated: ${payload.status}`);
      }
      void refreshAll();
    });

    socket.on(
      'responder:alert',
      (payload: { incidentId?: string; incidentCode?: string; escalated?: boolean }) => {
        if (payload?.incidentId && notifiedIncidentIdsRef.current.has(payload.incidentId)) {
          // Avoid redundant push alert chimes for an already-notified incident cluster
          void refreshAll();
          return;
        }
        if (payload?.incidentId) {
          notifiedIncidentIdsRef.current.add(payload.incidentId);
        }
        showToast(
          payload?.escalated
            ? `ESCALATED SOS ALERT (${payload.incidentCode || 'NEW'}) — Secondary access unlocked!`
            : `URGENT SOS ALERT (${payload.incidentCode || 'NEW'}) received!`
        );
        void refreshAll();
      }
    );

    socket.on('sos:activated', () => {
      showToast('SOS Activated — Primary responders notified');
      void refreshAll();
    });
    socket.on('sos:escalated', () => {
      showToast('SOS Escalated to secondary contacts');
      void refreshAll();
    });
    socket.on('sos:status_changed', (p: { status?: string }) => {
      if (p?.status) showToast(`SOS Status updated: ${p.status}`);
      void refreshAll();
    });
    socket.on('sos:alert_received', (p: { tier?: string }) => {
      showToast(
        p?.tier === 'secondary'
          ? 'ESCALATED SOS ALERT — Secondary access unlocked!'
          : 'URGENT SOS ALERT received!'
      );
      void refreshAll();
    });
    socket.on('sos:revoked', () => void refreshAll());
    socket.on('system:reset', () => void refreshAll());
    socket.on('incident:updated', () => void refreshAll());

    socket.on('telemetry:update', () => {
      void refreshAll();
    });

    socket.on('incidents:updated', () => {
      void refreshAll();
    });

    return () => {
      socket.disconnect();
    };
  }, [token, offlineSimulated, refreshAll, showToast]);

  async function handleLogin(targetEmail: string, targetPass: string) {
    setLoginErr(null);
    setLoading(true);
    try {
      const res = await api.login(targetEmail, targetPass);
      localStorage.setItem('pg_token', res.token);
      notifiedIncidentIdsRef.current.clear();
      setToken(res.token);
      setUser(res.user);
      if (res.user.role === 'responder') {
        setActiveTab('responder');
      } else if (res.user.role === 'coordinator') {
        setActiveTab('incidents');
      } else {
        setActiveTab('citizen');
      }
    } catch (err) {
      setLoginErr((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function handleLogout() {
    localStorage.removeItem('pg_token');
    notifiedIncidentIdsRef.current.clear();
    setToken(null);
    setUser(null);
    setSession(null);
    setAlerts([]);
    setIncidents([]);
  }

  // Login Screen
  if (!token || !user) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-4xl grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="rounded-3xl border border-slate-800 bg-slate-900/90 p-6 sm:p-8 flex flex-col justify-between space-y-6">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full bg-red-500/15 border border-red-500/30 px-3 py-1 text-xs font-bold text-red-300 mb-4">
                <ShieldAlert className="w-4 h-4" />
                HACKIGNITE PS04 • STRICT RLS PROTOTYPE
              </div>
              <h1 className="text-3xl font-black tracking-tight text-white">PulseGuard SOS</h1>
              <p className="text-sm text-slate-400 mt-2">
                Personal emergency distress alerts, continuous live telemetry, timer-driven
                escalation, and privacy-scoped multi-user incident coordination.
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleLogin(email, password);
              }}
              className="space-y-3"
            >
              <div>
                <label className="text-xs text-slate-400 block mb-1">Account Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white"
                  required
                />
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">Password</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white"
                  required
                />
              </div>
              {loginErr && (
                <div className="rounded-xl bg-red-950/60 border border-red-500/40 px-3 py-2 text-xs text-red-200">
                  {loginErr}
                </div>
              )}
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-sm cursor-pointer disabled:opacity-50"
              >
                {loading ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          </div>

          <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-sky-400" />
                Quick Demo Accounts (Password: demo1234)
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Sign in with one tap to test Citizen SOS, Primary Responders, Secondary Escalation,
                and Coordinator views.
              </p>
            </div>

            <div className="space-y-2.5">
              {demoAccounts.map((acc) => (
                <button
                  key={acc.id}
                  onClick={() => void handleLogin(acc.email, 'demo1234')}
                  className="w-full text-left rounded-xl border border-slate-800 bg-slate-950/80 hover:border-sky-500/60 p-3 transition flex items-center justify-between cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <span
                      className="w-3 h-3 rounded-full"
                      style={{ backgroundColor: acc.avatarColor }}
                    />
                    <div>
                      <div className="text-sm font-bold text-white">{acc.fullName}</div>
                      <div className="text-xs text-slate-400">{acc.email}</div>
                    </div>
                  </div>
                  <span className="text-[10px] uppercase font-bold px-2 py-1 rounded bg-slate-800 text-slate-300">
                    {acc.role}
                  </span>
                </button>
              ))}
              {demoAccounts.length === 0 && (
                <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-xl p-3">
                  Waiting for backend API at <code>{import.meta.env.VITE_API_URL || 'http://localhost:4000'}</code>...
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`min-h-screen pb-20 md:pb-8 transition-colors ${
        darkMode ? 'bg-slate-950 text-slate-100' : 'bg-slate-100 text-slate-900'
      }`}
    >
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/90 backdrop-blur px-4 py-3">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-red-600 flex items-center justify-center shadow-lg">
              <ShieldAlert className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="font-black text-base tracking-tight text-white leading-tight">
                PulseGuard SOS
              </div>
              <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${
                    wsConnected && !offlineSimulated ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
                {wsConnected && !offlineSimulated ? 'Realtime RLS Stream' : 'Offline / SMS Mode'}
              </div>
            </div>
          </div>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-xl p-1">
            <button
              onClick={() => setActiveTab('citizen')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'citizen' ? 'bg-red-600 text-white' : 'text-slate-300 hover:text-white'
              }`}
            >
              <Radio className="w-3.5 h-3.5" /> Citizen SOS
            </button>
            <button
              onClick={() => setActiveTab('responder')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'responder'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Siren className="w-3.5 h-3.5" /> Responder ({alerts.length})
            </button>
            <button
              onClick={() => setActiveTab('incidents')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'incidents'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" /> Incidents ({incidents.length})
            </button>
            <button
              onClick={() => setActiveTab('simulator')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'simulator'
                  ? 'bg-purple-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Flame className="w-3.5 h-3.5" /> Judge Simulator
            </button>
          </nav>

          {/* Right Controls: Quick User Switcher + Theme + Logout */}
          <div className="flex items-center gap-2">
            <select
              value={user.email}
              onChange={(e) => void handleLogin(e.target.value, 'demo1234')}
              className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-white max-w-[165px]"
              title="Quick switch demo account"
            >
              {demoAccounts.map((acc) => (
                <option key={acc.id} value={acc.email}>
                  {acc.fullName} ({acc.role})
                </option>
              ))}
            </select>

            <button
              onClick={() => setDarkMode((d) => !d)}
              className="p-2 rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-white cursor-pointer"
              title="Toggle Dark / Light Contrast"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              onClick={handleLogout}
              className="p-2 rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-red-400 cursor-pointer"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Toast Notification Banner */}
      {toast && (
        <div className="max-w-7xl mx-auto px-4 pt-3">
          <div className="rounded-xl border border-amber-500/60 bg-amber-500/15 px-4 py-2.5 text-xs font-bold text-amber-200 flex items-center gap-2">
            <Bell className="w-4 h-4 text-amber-400 shrink-0" />
            {toast}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 py-5">
        {activeTab === 'citizen' && (
          <CitizenView
            token={token}
            user={user}
            contacts={contacts}
            directory={directory}
            session={session}
            journey={journey}
            offlineSimulated={offlineSimulated}
            onToggleOffline={() => setOfflineSimulated((v) => !v)}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'responder' && (
          <ResponderView token={token} user={user} alerts={alerts} onRefresh={refreshAll} />
        )}

        {activeTab === 'incidents' && <IncidentsView incidents={incidents} />}

        {activeTab === 'simulator' && (
          <JudgeSimPanel
            token={token}
            demoAccounts={demoAccounts}
            currentUserId={user.id}
            onSwitchAccount={(e) => handleLogin(e, 'demo1234')}
            onRefresh={refreshAll}
          />
        )}
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-800 bg-slate-950/95 backdrop-blur grid grid-cols-4">
        <button
          onClick={() => setActiveTab('citizen')}
          className={`py-2.5 flex flex-col items-center text-[11px] font-semibold ${
            activeTab === 'citizen' ? 'text-red-400' : 'text-slate-400'
          }`}
        >
          <Radio className="w-4 h-4 mb-0.5" /> SOS
        </button>
        <button
          onClick={() => setActiveTab('responder')}
          className={`py-2.5 flex flex-col items-center text-[11px] font-semibold ${
            activeTab === 'responder' ? 'text-blue-400' : 'text-slate-400'
          }`}
        >
          <Siren className="w-4 h-4 mb-0.5" /> Alerts ({alerts.length})
        </button>
        <button
          onClick={() => setActiveTab('incidents')}
          className={`py-2.5 flex flex-col items-center text-[11px] font-semibold ${
            activeTab === 'incidents' ? 'text-amber-400' : 'text-slate-400'
          }`}
        >
          <Layers className="w-4 h-4 mb-0.5" /> Clusters
        </button>
        <button
          onClick={() => setActiveTab('simulator')}
          className={`py-2.5 flex flex-col items-center text-[11px] font-semibold ${
            activeTab === 'simulator' ? 'text-purple-400' : 'text-slate-400'
          }`}
        >
          <Flame className="w-4 h-4 mb-0.5" /> Sim
        </button>
      </nav>
    </div>
  );
}
