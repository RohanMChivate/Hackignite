import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Battery,
  CheckCircle2,
  Clock,
  Copy,
  MapPin,
  Navigation,
  PhoneCall,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Timer,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { api } from '../api';
import {
  CitizenSosSession,
  DemoAccount,
  SafeJourney,
  TrustedContact,
  UserProfile,
} from '../types';
import { LiveMap, MapMarkerPoint } from './LiveMap';

interface CitizenViewProps {
  token: string;
  user: UserProfile;
  contacts: TrustedContact[];
  directory: DemoAccount[];
  session: CitizenSosSession | null;
  journey: SafeJourney | null;
  offlineSimulated: boolean;
  onToggleOffline: () => void;
  onRefresh: () => Promise<void>;
}

export function CitizenView({
  token,
  user,
  contacts,
  directory,
  session,
  journey,
  offlineSimulated,
  onToggleOffline,
  onRefresh,
}: CitizenViewProps) {
  const [escalationSec, setEscalationSec] = useState(20);
  const [simulateMovement, setSimulateMovement] = useState(true);
  const [batteryPct, setBatteryPct] = useState(82);
  const [lat, setLat] = useState(user.lastLat ?? 15.3647);
  const [lng, setLng] = useState(user.lastLng ?? 75.124);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedSms, setCopiedSms] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());

  // Safe Journey form
  const [destLabel, setDestLabel] = useState('Hostel Block B');
  const [journeySec, setJourneySec] = useState(25);

  // Add contact form
  const [newContactId, setNewContactId] = useState('');
  const [newTier, setNewTier] = useState<'primary' | 'secondary'>('primary');
  const [newRelation, setNewRelation] = useState('Trusted Contact');

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const armingSecondsLeft = useMemo(() => {
    if (!session || session.status !== 'ARMING') return 0;
    const diff = new Date(session.armingExpiresAt).getTime() - nowMs;
    return Math.max(0, Math.ceil(diff / 1000));
  }, [session, nowMs]);

  const escalateSecondsLeft = useMemo(() => {
    if (!session || session.status !== 'ACTIVE' || !session.escalateAt) return 0;
    const diff = new Date(session.escalateAt).getTime() - nowMs;
    return Math.max(0, Math.ceil(diff / 1000));
  }, [session, nowMs]);

  const journeySecondsLeft = useMemo(() => {
    if (!journey || journey.status !== 'ACTIVE') return 0;
    const diff = new Date(journey.dueAt).getTime() - nowMs;
    return Math.max(0, Math.ceil(diff / 1000));
  }, [journey, nowMs]);

  const isSessionOpen =
    session &&
    ['ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(session.status);

  const mapMarkers: MapMarkerPoint[] = useMemo(() => {
    const pts: MapMarkerPoint[] = [];
    if (session && session.lastLat !== null && session.lastLng !== null) {
      pts.push({
        id: session.id,
        label: user.fullName,
        sublabel: `Battery: ${session.lastBattery ?? batteryPct}% • ${session.status}`,
        lat: session.lastLat,
        lng: session.lastLng,
        color: '#ef4444',
        kind: 'user',
        trajectory: session.trajectory,
      });
      for (const r of session.responders) {
        if (r.responderLat !== null && r.responderLng !== null) {
          pts.push({
            id: r.id,
            label: r.fullName,
            sublabel: `${r.status}${r.etaSeconds !== null ? ` • ETA ${r.etaSeconds}s` : ''}`,
            lat: r.responderLat,
            lng: r.responderLng,
            color: r.avatarColor || '#3b82f6',
            kind: 'responder',
          });
        }
      }
    } else {
      pts.push({
        id: user.id,
        label: user.fullName,
        sublabel: 'Ready (Not Sharing)',
        lat,
        lng,
        color: '#64748b',
        kind: 'user',
      });
    }
    return pts;
  }, [session, user, batteryPct, lat, lng]);

  async function handleTriggerSos() {
    setError(null);
    setBusy(true);
    try {
      await api.triggerSos(token, {
        lat,
        lng,
        batteryPct,
        escalationTimeoutSec: escalationSec,
        simulateMovement,
      });
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelArming() {
    if (!session) return;
    setError(null);
    setBusy(true);
    try {
      await api.cancelSos(token, session.id);
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleStopSharing() {
    if (!session) return;
    setError(null);
    setBusy(true);
    try {
      await api.stopSharingSos(token, session.id);
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleManualMovePing() {
    if (!session) return;
    setError(null);
    const nextLat = Number(((session.lastLat ?? lat) + 0.00035).toFixed(6));
    const nextLng = Number(((session.lastLng ?? lng) + 0.00028).toFixed(6));
    const nextBat = Math.max(5, (session.lastBattery ?? batteryPct) - 2);
    setLat(nextLat);
    setLng(nextLng);
    setBatteryPct(nextBat);
    try {
      await api.pushTelemetry(token, session.id, {
        lat: nextLat,
        lng: nextLng,
        batteryPct: nextBat,
        speedMps: 2.1,
        headingDeg: 42,
      });
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function handleUseRealGps() {
    if (!navigator.geolocation) {
      setError('Geolocation API unavailable in this browser');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const gLat = Number(pos.coords.latitude.toFixed(6));
        const gLng = Number(pos.coords.longitude.toFixed(6));
        setLat(gLat);
        setLng(gLng);
        if (session && isSessionOpen) {
          await api.pushTelemetry(token, session.id, {
            lat: gLat,
            lng: gLng,
            batteryPct,
            speedMps: pos.coords.speed ?? 1.0,
            headingDeg: pos.coords.heading ?? 0,
          });
          await onRefresh();
        }
      },
      (err) => setError(`GPS error: ${err.message}`)
    );
  }

  async function handleStartJourney() {
    setError(null);
    setBusy(true);
    try {
      await api.startJourney(token, {
        destinationLabel: destLabel,
        durationSeconds: journeySec,
        lat,
        lng,
        batteryPct,
      });
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckIn() {
    if (!journey) return;
    setError(null);
    setBusy(true);
    try {
      await api.checkInJourney(token, journey.id);
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddContact() {
    if (!newContactId) return;
    setError(null);
    try {
      await api.saveContact(token, {
        contactUserId: newContactId,
        tier: newTier,
        relationship: newRelation,
      });
      setNewContactId('');
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function handleRemoveContact(contactId: string) {
    setError(null);
    try {
      await api.deleteContact(token, contactId);
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function handleCopySms() {
    if (!session?.offlineSmsPayload) return;
    navigator.clipboard?.writeText(session.offlineSmsPayload);
    setCopiedSms(true);
    setTimeout(() => setCopiedSms(false), 1800);
  }

  const availableDirectory = directory.filter(
    (d) => !contacts.some((c) => c.contactUserId === d.id)
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Column: SOS Trigger / Active Status + Offline SMS + Safe Journey */}
      <div className="lg:col-span-5 space-y-4">
        {error && (
          <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {/* SOS Trigger Card */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-red-400" />
                Personal Emergency SOS
              </h2>
              <p className="text-xs text-slate-400">
                Strict privacy: telemetry streams only while active & authorized.
              </p>
            </div>
            <button
              onClick={onToggleOffline}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium border transition ${
                offlineSimulated
                  ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                  : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
              title="Simulate mobile data drop to test Offline SMS fallback"
            >
              <WifiOff className="w-3.5 h-3.5" />
              {offlineSimulated ? 'Data Dropped (SMS)' : 'Simulate Data Drop'}
            </button>
          </div>

          {!isSessionOpen ? (
            <div className="flex flex-col items-center py-4 space-y-5">
              <button
                onClick={handleTriggerSos}
                disabled={busy}
                className="sos-pulse-ring w-44 h-44 rounded-full bg-gradient-to-br from-red-500 to-rose-700 hover:from-red-400 hover:to-rose-600 active:scale-95 transition flex flex-col items-center justify-center border-4 border-red-300/40 shadow-2xl cursor-pointer disabled:opacity-50"
              >
                <AlertTriangle className="w-10 h-10 text-white mb-1" />
                <span className="text-2xl font-black tracking-wider text-white">SOS</span>
                <span className="text-[11px] font-medium text-red-100 mt-0.5">
                  5s Cancel Guard
                </span>
              </button>

              <div className="w-full grid grid-cols-2 gap-3 text-xs">
                <label className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                  <span className="text-slate-400 block mb-1">Escalation Timeout</span>
                  <select
                    value={escalationSec}
                    onChange={(e) => setEscalationSec(Number(e.target.value))}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100"
                  >
                    <option value={10}>10 sec (Fast Demo)</option>
                    <option value={20}>20 sec (Standard)</option>
                    <option value={45}>45 sec</option>
                    <option value={60}>60 sec</option>
                  </select>
                </label>

                <label className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 flex flex-col justify-between cursor-pointer">
                  <span className="text-slate-400">Simulated GPS Walk</span>
                  <div className="flex items-center gap-2 mt-1">
                    <input
                      type="checkbox"
                      checked={simulateMovement}
                      onChange={(e) => setSimulateMovement(e.target.checked)}
                      className="accent-red-500 w-4 h-4"
                    />
                    <span className="text-slate-200 font-medium">Auto-stream path</span>
                  </div>
                </label>
              </div>

              {session?.status === 'CANCELLED' && (
                <div className="w-full rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300 text-center">
                  Last SOS was cancelled inside the 5-second guard. Zero responder notifications were sent.
                </div>
              )}
              {session?.status === 'RESOLVED' && (
                <div className="w-full rounded-xl border border-slate-700 bg-slate-950/60 px-3 py-2 text-xs text-slate-300 text-center">
                  Previous session resolved & live location sharing stopped.
                </div>
              )}
            </div>
          ) : session?.status === 'ARMING' ? (
            <div className="flex flex-col items-center py-5 space-y-4">
              <div className="w-36 h-36 rounded-full border-4 border-amber-400 bg-amber-500/15 flex flex-col items-center justify-center">
                <span className="text-4xl font-black text-amber-300">{armingSecondsLeft}s</span>
                <span className="text-xs uppercase tracking-wider text-amber-200 mt-1">
                  Arming SOS
                </span>
              </div>
              <p className="text-xs text-center text-slate-300">
                Responders are <strong>NOT</strong> notified yet. Tap cancel if triggered accidentally.
              </p>
              <button
                onClick={handleCancelArming}
                disabled={busy}
                className="w-full py-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-sm tracking-wide transition cursor-pointer"
              >
                CANCEL SOS ACCIDENTALLY TRIGGERED
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Active Status Banner */}
              <div
                className={`rounded-xl border p-3.5 ${
                  session?.status === 'ESCALATED'
                    ? 'border-purple-500/60 bg-purple-950/40'
                    : session?.status === 'EN_ROUTE' || session?.status === 'ACKNOWLEDGED'
                    ? 'border-emerald-500/50 bg-emerald-950/30'
                    : 'border-red-500/60 bg-red-950/40'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-950/70 text-white">
                    {session?.status}
                  </span>
                  {session?.incident && (
                    <span className="text-xs font-semibold text-amber-300">
                      Cluster {session.incident.code} ({session.incident.activeAlertCount} alerts)
                    </span>
                  )}
                </div>

                {session?.status === 'ACTIVE' && (
                  <p className="text-xs text-red-200 mt-2 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Auto-escalating to secondary contacts in{' '}
                    <strong className="text-white">{escalateSecondsLeft}s</strong> if unacknowledged
                  </p>
                )}
                {session?.status === 'ESCALATED' && (
                  <p className="text-xs text-purple-200 mt-2">
                    Escalated! Secondary trusted contacts now have authorized live access.
                  </p>
                )}
              </div>

              {/* Telemetry Controls */}
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5">
                  <div className="text-slate-400 flex items-center gap-1">
                    <Battery className="w-3.5 h-3.5 text-emerald-400" /> Battery
                  </div>
                  <div className="text-base font-bold text-white mt-0.5">
                    {session?.lastBattery ?? batteryPct}%
                  </div>
                </div>
                <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5">
                  <div className="text-slate-400 flex items-center gap-1">
                    <Navigation className="w-3.5 h-3.5 text-sky-400" /> Points
                  </div>
                  <div className="text-base font-bold text-white mt-0.5">
                    {session?.trajectory.length ?? 1}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5">
                  <div className="text-slate-400 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-rose-400" /> Speed
                  </div>
                  <div className="text-base font-bold text-white mt-0.5">
                    {(session?.lastSpeedMps ?? 0).toFixed(1)} m/s
                  </div>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={handleManualMovePing}
                  className="flex-1 py-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 cursor-pointer"
                >
                  + Ping Movement Step
                </button>
                <button
                  onClick={handleUseRealGps}
                  className="flex-1 py-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 cursor-pointer"
                >
                  Use Browser GPS
                </button>
              </div>

              {/* Responder Status & Live ETA List */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Responder Status & Live ETA
                </div>
                {session?.responders.length === 0 && (
                  <p className="text-xs text-slate-500">Notifying trusted contacts...</p>
                )}
                {session?.responders.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2.5"
                  >
                    <div>
                      <div className="text-sm font-semibold text-white flex items-center gap-2">
                        {r.fullName}
                        <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                          {r.tierNotified}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        {r.distanceMeters !== null
                          ? `${r.distanceMeters}m away • ETA ~${Math.ceil((r.etaSeconds ?? 0) / 60)} min (${r.etaSeconds}s)`
                          : 'Distance pending'}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-bold px-2 py-1 rounded-lg ${
                        r.status === 'EN_ROUTE'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : r.status === 'ACKNOWLEDGED'
                          ? 'bg-sky-500/20 text-sky-300'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                ))}
              </div>

              {/* Automated Simultaneous Call & SMS Dispatch Logs */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Simultaneous Automated Call & SMS Dispatch (Twilio)
                </div>
                {!session?.dispatchLogs || session.dispatchLogs.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Dispatching simultaneous calls & SMS to all primary contacts...
                  </p>
                ) : (
                  session.dispatchLogs.map((d, idx) => (
                    <div
                      key={`${d.phone}-${d.channel}-${idx}`}
                      className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                    >
                      <div className="pr-2">
                        <div className="font-semibold text-white">
                          {d.channel === 'CALL' ? '📞 Voice Call' : '💬 SMS'} → {d.targetName} ({d.phone})
                        </div>
                        <div className="text-[11px] text-slate-400">{d.detail}</div>
                      </div>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase shrink-0 ${
                          d.status === 'SENT'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : d.status === 'FAILED'
                            ? 'bg-red-500/20 text-red-300'
                            : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {d.status}
                      </span>
                    </div>
                  ))
                )}
              </div>

              {/* Stop Sharing & Resolve Control */}
              <button
                onClick={handleStopSharing}
                disabled={busy}
                className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                I'm Safe — Stop Sharing & Resolve SOS
              </button>
            </div>
          )}
        </div>

        {/* Simulated Offline SMS Fallback Card */}
        {(offlineSimulated || session?.offlineSmsPayload) && (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-950/20 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                <WifiOff className="w-4 h-4" />
                Simulated Offline SMS Fallback Payload
              </span>
              {session?.offlineSmsPayload && (
                <button
                  onClick={handleCopySms}
                  className="text-xs flex items-center gap-1 text-amber-200 hover:text-white cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedSms ? 'Copied!' : 'Copy'}
                </button>
              )}
            </div>
            <p className="text-xs font-mono bg-slate-950/90 border border-slate-800 rounded-lg p-2.5 text-amber-100 break-all">
              {session?.offlineSmsPayload ||
                `SOS [PREVIEW] ${user.fullName} GPS:${lat.toFixed(5)},${lng.toFixed(5)} Bat:${batteryPct}% https://maps.google.com/?q=${lat.toFixed(5)},${lng.toFixed(5)}`}
            </p>
          </div>
        )}

        {/* Opt-In Safe-Journey Check-In Timer */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Timer className="w-4 h-4 text-sky-400" />
              Safe-Journey Check-In Timer
            </h3>
            <span className="text-[11px] text-slate-400">Auto-SOS if missed</span>
          </div>

          {journey && journey.status === 'ACTIVE' ? (
            <div className="space-y-3 rounded-xl border border-sky-500/40 bg-sky-950/30 p-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs text-sky-300">Destination: {journey.destinationLabel}</div>
                  <div className="text-lg font-black text-white">{journeySecondsLeft}s remaining</div>
                </div>
                <button
                  onClick={handleCheckIn}
                  disabled={busy}
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Confirm Arrival
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                value={destLabel}
                onChange={(e) => setDestLabel(e.target.value)}
                placeholder="Destination"
                className="sm:col-span-2 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
              />
              <div className="flex gap-2">
                <select
                  value={journeySec}
                  onChange={(e) => setJourneySec(Number(e.target.value))}
                  className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-2 py-2 text-xs text-white"
                >
                  <option value={15}>15s (Demo)</option>
                  <option value={30}>30s</option>
                  <option value={300}>5 min</option>
                  <option value={900}>15 min</option>
                </select>
                <button
                  onClick={handleStartJourney}
                  disabled={busy}
                  className="px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer"
                >
                  Start
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right Column: Live Trajectory Map + Trusted Contact Configuration */}
      <div className="lg:col-span-7 space-y-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Live Coordinate & Trajectory View</h3>
            <span className="text-xs text-slate-400">
              {lat.toFixed(5)}, {lng.toFixed(5)}
            </span>
          </div>
          <LiveMap
            markers={mapMarkers}
            clusters={
              session?.incident
                ? [
                    {
                      id: session.incident.id,
                      code: session.incident.code,
                      lat: session.incident.centroidLat,
                      lng: session.incident.centroidLng,
                      radiusMeters: 350,
                      activeAlertCount: session.incident.activeAlertCount,
                    },
                  ]
                : []
            }
            heightClass="h-80"
            offlineMode={offlineSimulated}
          />
        </div>

        {/* Trusted Contacts Configuration */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 space-y-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-emerald-400" />
            Trusted Contacts Setup (Primary & Secondary Escalation)
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {contacts.map((c) => (
              <div
                key={c.id}
                className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2.5"
              >
                <div>
                  <div className="text-sm font-semibold text-white flex items-center gap-2">
                    {c.fullName}
                    <span
                      className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${
                        c.tier === 'primary'
                          ? 'bg-blue-500/20 text-blue-300'
                          : 'bg-purple-500/20 text-purple-300'
                      }`}
                    >
                      {c.tier}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400">{c.relationship}</div>
                </div>
                <button
                  onClick={() => handleRemoveContact(c.id)}
                  className="text-slate-500 hover:text-red-400 p-1 cursor-pointer"
                  title="Remove trusted contact"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          {availableDirectory.length > 0 && (
            <div className="pt-2 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-4 gap-2">
              <select
                value={newContactId}
                onChange={(e) => setNewContactId(e.target.value)}
                className="sm:col-span-2 bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
              >
                <option value="">Select user to add...</option>
                {availableDirectory.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.fullName} ({d.role})
                  </option>
                ))}
              </select>
              <select
                value={newTier}
                onChange={(e) => setNewTier(e.target.value as 'primary' | 'secondary')}
                className="bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
              >
                <option value="primary">Primary Tier</option>
                <option value="secondary">Secondary Tier</option>
              </select>
              <button
                onClick={handleAddContact}
                disabled={!newContactId}
                className="rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold text-white px-3 py-2 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
