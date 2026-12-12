import { useMemo } from 'react';
import { EyeOff, Layers, Radio, Shield } from 'lucide-react';
import { IncidentClusterView } from '../types';
import { LiveMap, MapClusterRing, MapMarkerPoint } from './LiveMap';

interface IncidentsViewProps {
  incidents: IncidentClusterView[];
}

export function IncidentsView({ incidents }: IncidentsViewProps) {
  const clusters: MapClusterRing[] = useMemo(
    () =>
      incidents.map((inc) => ({
        id: inc.id,
        code: inc.code,
        lat: inc.centroidLat,
        lng: inc.centroidLng,
        radiusMeters: inc.radiusMeters,
        activeAlertCount: inc.activeAlertCount,
      })),
    [incidents]
  );

  const markers: MapMarkerPoint[] = useMemo(() => {
    const pts: MapMarkerPoint[] = [];
    for (const inc of incidents) {
      for (const a of inc.authorizedAlerts) {
        if (a.lat !== null && a.lng !== null) {
          pts.push({
            id: a.sessionId,
            label: a.userName,
            sublabel: `${inc.code} • ${a.status} • Bat ${a.batteryPct ?? '--'}%`,
            lat: a.lat,
            lng: a.lng,
            color: a.avatarColor || '#ef4444',
            kind: 'user',
          });
        }
      }
    }
    return pts;
  }, [incidents]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Layers className="w-5 h-5 text-amber-400" />
            Multi-User Incident Coordination
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Nearby alerts (≤350m, ≤5 min) cluster around a representative incident centroid while
            enforcing strict per-user location authorization.
          </p>
        </div>

        {incidents.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center space-y-2">
            <Radio className="w-8 h-8 text-slate-500 mx-auto" />
            <div className="text-sm font-semibold text-slate-200">No Clustered Incidents Visible</div>
            <p className="text-xs text-slate-400">
              Use the <strong>Judge Simulator</strong> tab or trigger nearby SOS alerts to see
              real-time spatiotemporal clustering and privacy scoping.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {incidents.map((inc) => (
              <div
                key={inc.id}
                className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-base font-black text-amber-300">{inc.code}</span>
                    <div className="text-xs text-slate-400">
                      Centroid: {inc.centroidLat.toFixed(5)}, {inc.centroidLng.toFixed(5)}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                      inc.status === 'ACTIVE'
                        ? 'bg-red-500/20 text-red-300'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {inc.status} • {inc.activeAlertCount} alerts
                  </span>
                </div>

                {inc.redactedAlertCount > 0 && (
                  <div className="rounded-xl border border-slate-700 bg-slate-950/80 px-3 py-2 text-xs text-slate-300 flex items-center gap-2">
                    <EyeOff className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      <strong>{inc.redactedAlertCount}</strong> additional alert(s) in this cluster
                      are strictly redacted because you are not an authorized responder for those
                      users.
                    </span>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Authorized Individual Alerts ({inc.authorizedAlerts.length})
                  </div>
                  {inc.authorizedAlerts.length === 0 ? (
                    <div className="text-xs text-slate-500 flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5" />
                      Coordinator summary view only — individual user coordinates remain private.
                    </div>
                  ) : (
                    inc.authorizedAlerts.map((a) => (
                      <div
                        key={a.sessionId}
                        className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full"
                            style={{ backgroundColor: a.avatarColor }}
                          />
                          <span className="font-semibold text-white">{a.userName}</span>
                          {a.escalated && (
                            <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[10px] font-bold">
                              ESCALATED
                            </span>
                          )}
                        </div>
                        <span className="font-bold text-slate-200">{a.status}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="lg:col-span-7">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 space-y-3">
          <h3 className="text-sm font-bold text-white">
            Incident Cluster Centroid & Authorized User Pins
          </h3>
          <LiveMap markers={markers} clusters={clusters} heightClass="h-[460px]" />
        </div>
      </div>
    </div>
  );
}
