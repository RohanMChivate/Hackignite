import { useMemo, useState } from 'react';
import {
  Battery,
  Check,
  Clock,
  Lock,
  MapPin,
  Navigation,
  ShieldCheck,
  Siren,
} from 'lucide-react';
import { api } from '../api';
import { ResponderAlert, UserProfile } from '../types';
import { LiveMap, MapClusterRing, MapMarkerPoint } from './LiveMap';

interface ResponderViewProps {
  token: string;
  user: UserProfile;
  alerts: ResponderAlert[];
  onRefresh: () => Promise<void>;
}

export function ResponderView({ token, user, alerts, onRefresh }: ResponderViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mapMarkers: MapMarkerPoint[] = useMemo(() => {
    const pts: MapMarkerPoint[] = [];
    if (user.lastLat !== null && user.lastLng !== null) {
      pts.push({
        id: user.id,
        label: `${user.fullName} (You)`,
        sublabel: 'Responder Position',
        lat: user.lastLat,
        lng: user.lastLng,
        color: '#3b82f6',
        kind: 'responder',
      });
    }
    for (const a of alerts) {
      if (a.isSharingLive && a.lastLat !== null && a.lastLng !== null) {
        pts.push({
          id: a.sessionId,
          label: a.ownerName,
          sublabel: `${a.status} • Bat ${a.lastBattery ?? '?'}%`,
          lat: a.lastLat,
          lng: a.lastLng,
          color: a.ownerColor || '#ef4444',
          kind: 'user',
          trajectory: a.trajectory,
        });
      }
    }
    return pts;
  }, [alerts, user]);

  const clusters: MapClusterRing[] = useMemo(() => {
    const seen = new Map<string, MapClusterRing>();
    for (const a of alerts) {
      if (a.incident && !seen.has(a.incident.id)) {
        seen.set(a.incident.id, {
          id: a.incident.id,
          code: a.incident.code,
          lat: a.incident.centroidLat,
          lng: a.incident.centroidLng,
          radiusMeters: 350,
          activeAlertCount: a.incident.activeAlertCount,
        });
      }
    }
    return Array.from(seen.values());
  }, [alerts]);

  async function handleUpdateStatus(
    sessionId: string,
    status: 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED'
  ) {
    setError(null);
    setBusyId(sessionId);
    try {
      await api.updateResponderStatus(token, sessionId, {
        status,
        responderLat: user.lastLat ?? undefined,
        responderLng: user.lastLng ?? undefined,
      });
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <Siren className="w-5 h-5 text-blue-400" />
                Authorized Responder Feed
              </h2>
              <p className="text-xs text-slate-400">
                PostgreSQL RLS enforces strict per-user & post-escalation visibility.
              </p>
            </div>
            <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-slate-800 text-slate-200">
              {alerts.length} visible
            </span>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-4 py-3 text-xs text-red-200">
            {error}
          </div>
        )}

        {alerts.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center space-y-2">
            <Lock className="w-8 h-8 text-slate-500 mx-auto" />
            <div className="text-sm font-semibold text-slate-200">
              No Active Authorized Alerts
            </div>
            <p className="text-xs text-slate-400 max-w-sm mx-auto">
              If you are a <strong>secondary</strong> contact, alerts remain strictly hidden by RLS
              until the escalation timeout expires. Alerts during the 5s arming guard are also hidden.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {alerts.map((a) => (
              <div
                key={a.sessionId}
                className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{ backgroundColor: a.ownerColor }}
                      />
                      <span className="font-bold text-white">{a.ownerName}</span>
                      <span
                        className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${
                          a.myTier === 'primary'
                            ? 'bg-blue-500/20 text-blue-300'
                            : 'bg-purple-500/20 text-purple-300'
                        }`}
                      >
                        {a.myTier}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {a.ownerPhone} • Source: {a.triggerSource}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-bold px-2 py-1 rounded-lg ${
                      a.status === 'RESOLVED'
                        ? 'bg-slate-800 text-slate-400'
                        : a.status === 'ESCALATED'
                        ? 'bg-purple-500/20 text-purple-300'
                        : 'bg-red-500/20 text-red-300'
                    }`}
                  >
                    {a.status}
                  </span>
                </div>

                {a.incident && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200 flex items-center justify-between">
                    <span>Clustered Incident {a.incident.code}</span>
                    <span>{a.incident.activeAlertCount} total alerts in area</span>
                  </div>
                )}

                {a.isSharingLive ? (
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2">
                      <div className="text-slate-400 flex items-center gap-1">
                        <Battery className="w-3 h-3 text-emerald-400" /> Battery
                      </div>
                      <div className="font-bold text-white mt-0.5">{a.lastBattery ?? '--'}%</div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2">
                      <div className="text-slate-400 flex items-center gap-1">
                        <Navigation className="w-3 h-3 text-sky-400" /> Distance
                      </div>
                      <div className="font-bold text-white mt-0.5">
                        {a.distanceMeters !== null ? `${a.distanceMeters}m` : '--'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2">
                      <div className="text-slate-400 flex items-center gap-1">
                        <Clock className="w-3 h-3 text-amber-400" /> ETA
                      </div>
                      <div className="font-bold text-white mt-0.5">
                        {a.etaSeconds !== null ? `${a.etaSeconds}s` : '--'}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-400 flex items-center gap-2">
                    <Lock className="w-3.5 h-3.5" />
                    Live coordinates & trajectory revoked (session stopped/resolved).
                  </div>
                )}

                {a.isSharingLive && (
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <button
                      onClick={() => handleUpdateStatus(a.sessionId, 'ACKNOWLEDGED')}
                      disabled={busyId === a.sessionId || a.assignmentStatus === 'ACKNOWLEDGED'}
                      className="py-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" /> Acknowledge
                    </button>
                    <button
                      onClick={() => handleUpdateStatus(a.sessionId, 'EN_ROUTE')}
                      disabled={busyId === a.sessionId || a.assignmentStatus === 'EN_ROUTE'}
                      className="py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <MapPin className="w-3.5 h-3.5" /> En Route
                    </button>
                    <button
                      onClick={() => handleUpdateStatus(a.sessionId, 'RESOLVED')}
                      disabled={busyId === a.sessionId}
                      className="py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" /> Resolve
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="lg:col-span-7">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Authorized Live Responder Map</h3>
            <span className="text-xs text-slate-400">
              Showing only authorized SOS trajectories
            </span>
          </div>
          <LiveMap markers={mapMarkers} clusters={clusters} heightClass="h-[460px]" />
        </div>
      </div>
    </div>
  );
}
