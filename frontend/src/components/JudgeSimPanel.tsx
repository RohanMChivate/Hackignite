import { useState } from 'react';
import { FastForward, Flame, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { api } from '../api';
import { DemoAccount } from '../types';

interface JudgeSimPanelProps {
  token: string;
  demoAccounts: DemoAccount[];
  currentUserId: string;
  onSwitchAccount: (email: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function JudgeSimPanel({
  token,
  demoAccounts,
  currentUserId,
  onSwitchAccount,
  onRefresh,
}: JudgeSimPanelProps) {
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [timeoutSec, setTimeoutSec] = useState(15);

  async function runAction(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    setStatusMsg(null);
    try {
      await fn();
      await onRefresh();
      setStatusMsg(label);
    } catch (e) {
      setStatusMsg(`Error: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-amber-500/40 bg-slate-900/90 p-5 space-y-4">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Flame className="w-5 h-5 text-amber-400" />
            Hackathon Judge & Simulation Harness
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Trigger simultaneous clustered SOS alerts with live moving GPS traces & battery drain,
            verify strict PostgreSQL RLS access scoping across accounts, and test instant
            escalation.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
            <div className="text-sm font-bold text-white">1. Spawn Clustered Multi-User SOS</div>
            <p className="text-xs text-slate-400">
              Triggers Aarav & Diya simultaneously ~155m apart near JCET Hubballi with moving
              trajectories.
            </p>
            <div className="flex items-center gap-2">
              <select
                value={timeoutSec}
                onChange={(e) => setTimeoutSec(Number(e.target.value))}
                className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white"
              >
                <option value={10}>Escalate in 10s</option>
                <option value={15}>Escalate in 15s</option>
                <option value={30}>Escalate in 30s</option>
              </select>
              <button
                onClick={() =>
                  runAction(
                    'Spawned Aarav + Diya clustered SOS alerts! Switch to Priya, Rohan, or Vikram to inspect RLS scoping.',
                    () => api.simSpawnCluster(token, timeoutSec)
                  )
                }
                disabled={busy}
                className="flex-1 py-2 px-3 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Spawn Cluster
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
            <div className="text-sm font-bold text-white">2. Fast-Forward Escalation</div>
            <p className="text-xs text-slate-400">
              Forces unacknowledged ACTIVE alerts to expire immediately so Secondary Responder
              (Vikram) unlocks via RLS.
            </p>
            <button
              onClick={() =>
                runAction(
                  'Escalated active unacknowledged sessions to secondary responders!',
                  () => api.simFastForwardEscalation(token)
                )
              }
              disabled={busy}
              className="w-full py-2 px-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <FastForward className="w-4 h-4" /> Escalate Now
            </button>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
            <div className="text-sm font-bold text-white">3. Reset Demo State</div>
            <p className="text-xs text-slate-400">
              Clears all SOS sessions, telemetry points, incidents, and safe journeys for a fresh
              walkthrough.
            </p>
            <button
              onClick={() =>
                runAction('Reset all demo sessions & incidents cleanly.', () => api.simReset(token))
              }
              disabled={busy}
              className="w-full py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className="w-4 h-4" /> Reset All
            </button>
          </div>
        </div>

        {statusMsg && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-200">
            {statusMsg}
          </div>
        )}
      </div>

      {/* Strict Access Scoping Test Matrix */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 space-y-4">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Users className="w-4 h-4 text-sky-400" />
            1-Click Account Switcher (Verify Strict RLS Access Scoping)
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Each click issues a fresh JWT for that user. PostgreSQL enforces RLS on every query:
            Priya sees ONLY Aarav, Rohan sees ONLY Diya, Vikram sees BOTH only after escalation,
            and Campus Dispatch sees incident centroids without private telemetry.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {demoAccounts.map((acc) => {
            const isActive = acc.id === currentUserId;
            return (
              <button
                key={acc.id}
                onClick={() => onSwitchAccount(acc.email)}
                className={`text-left rounded-xl border p-3.5 transition cursor-pointer ${
                  isActive
                    ? 'border-sky-500 bg-sky-500/15'
                    : 'border-slate-800 bg-slate-950/70 hover:border-slate-600'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-3 h-3 rounded-full"
                      style={{ backgroundColor: acc.avatarColor }}
                    />
                    <span className="font-bold text-sm text-white">{acc.fullName}</span>
                  </div>
                  {isActive && <ShieldCheck className="w-4 h-4 text-sky-400" />}
                </div>
                <div className="text-xs text-slate-400 mt-1">
                  {acc.email} • <span className="uppercase font-semibold">{acc.role}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
