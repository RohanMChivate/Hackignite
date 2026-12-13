import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { mobileApi } from '../api';
import { MobileLeafletMap, MobileMapMarker } from '../components/MobileLeafletMap';
import {
  callPhoneNumber,
  checkAndRequestSimPermissions,
  dispatchSilentSimEmergency,
  hapticHeavyTap,
  hapticWarning,
  LocalSimDispatchLog,
  readDeviceBatteryPct,
  readDeviceGps,
  sendNativeSms,
} from '../nativeActions';
import {
  CitizenSosSession,
  ExternalContact,
  SafeJourney,
  TrustedContact,
  UserProfile,
} from '../types';

interface CitizenScreenProps {
  serverUrl: string;
  token: string;
  user: UserProfile;
  trustedContacts: TrustedContact[];
  externalContacts: ExternalContact[];
  session: CitizenSosSession | null;
  journey: SafeJourney | null;
  offlineSimulated: boolean;
  onToggleOffline: (val: boolean) => void;
  onRefresh: () => Promise<void>;
}

export function CitizenScreen({
  serverUrl,
  token,
  user,
  trustedContacts,
  externalContacts,
  session,
  journey,
  offlineSimulated,
  onToggleOffline,
  onRefresh,
}: CitizenScreenProps) {
  const [escalationSec, setEscalationSec] = useState(20);
  const [simulateMovement, setSimulateMovement] = useState(false);
  const [lat, setLat] = useState(user.lastLat ?? 15.3647);
  const [lng, setLng] = useState(user.lastLng ?? 75.124);
  const [batteryPct, setBatteryPct] = useState(85);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const [simPerms, setSimPerms] = useState({
    nativeModuleAvailable: false,
    smsGranted: false,
    callGranted: false,
  });
  const [localSimLogs, setLocalSimLogs] = useState<LocalSimDispatchLog[]>([]);
  const primarySimFiredRef = useRef<Set<string>>(new Set());
  const secondarySimFiredRef = useRef<Set<string>>(new Set());

  // Custom phone contact inputs
  const [extName, setExtName] = useState('');
  const [extPhone, setExtPhone] = useState('');
  const [extTier, setExtTier] = useState<'primary' | 'secondary'>('primary');

  // Safe Journey inputs
  const [destLabel, setDestLabel] = useState('Campus Hostel');
  const [journeySec, setJourneySec] = useState('25');

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  // Read real Android battery, GPS & SIM permissions on mount
  useEffect(() => {
    void (async () => {
      const perms = await checkAndRequestSimPermissions();
      setSimPerms(perms);
      const bat = await readDeviceBatteryPct();
      setBatteryPct(bat);
      const gps = await readDeviceGps();
      if (gps) {
        setLat(gps.lat);
        setLng(gps.lng);
      }
    })();
  }, []);

  const isSessionOpen =
    session &&
    ['ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(session.status);

  // Automatic silent SIM SMS + direct Call when SOS transitions from ARMING -> ACTIVE / ESCALATED
  useEffect(() => {
    if (!session || !isSessionOpen || session.status === 'ARMING') return;

    const primaryPhones = [
      ...externalContacts.filter((c) => c.tier === 'primary').map((c) => c.phone),
      ...trustedContacts.filter((c) => c.tier === 'primary').map((c) => c.phone),
    ];
    const secondaryPhones = [
      ...externalContacts.filter((c) => c.tier === 'secondary').map((c) => c.phone),
      ...trustedContacts.filter((c) => c.tier === 'secondary').map((c) => c.phone),
    ];

    const curLat = session.lastLat ?? lat;
    const curLng = session.lastLng ?? lng;
    const curBat = session.lastBattery ?? batteryPct;
    const smsText =
      session.offlineSmsPayload ||
      `SOS! ${user.fullName} needs help. GPS:${curLat.toFixed(5)},${curLng.toFixed(5)} Bat:${curBat}% https://maps.google.com/?q=${curLat.toFixed(5)},${curLng.toFixed(5)}`;

    if (!primarySimFiredRef.current.has(session.id)) {
      primarySimFiredRef.current.add(session.id);
      void (async () => {
        const res = await dispatchSilentSimEmergency({
          phones: primaryPhones,
          smsMessage: smsText,
          placeCall: true,
        });
        setLocalSimLogs(res);
      })();
    }

    if (session.escalatedAt && !secondarySimFiredRef.current.has(session.id)) {
      secondarySimFiredRef.current.add(session.id);
      if (secondaryPhones.length > 0) {
        void (async () => {
          const res = await dispatchSilentSimEmergency({
            phones: secondaryPhones,
            smsMessage: `[ESCALATED] ${smsText}`,
            placeCall: false,
          });
          setLocalSimLogs((prev) => [...prev, ...res]);
        })();
      }
    }
  }, [
    session,
    isSessionOpen,
    externalContacts,
    trustedContacts,
    lat,
    lng,
    batteryPct,
    user.fullName,
  ]);

  // Stream real device GPS + battery while SOS is active (when not offline & not simulated trace)
  useEffect(() => {
    if (!session || !isSessionOpen || session.status === 'ARMING' || offlineSimulated || simulateMovement) {
      return;
    }
    const timer = setInterval(() => {
      void (async () => {
        const gps = await readDeviceGps();
        const bat = await readDeviceBatteryPct();
        setBatteryPct(bat);
        if (gps) {
          setLat(gps.lat);
          setLng(gps.lng);
          await mobileApi
            .pushTelemetry(serverUrl, token, session.id, {
              lat: gps.lat,
              lng: gps.lng,
              batteryPct: bat,
              speedMps: gps.speedMps,
              headingDeg: gps.headingDeg,
            })
            .catch(() => {});
          await onRefresh();
        }
      })();
    }, 5000);
    return () => clearInterval(timer);
  }, [session, isSessionOpen, offlineSimulated, simulateMovement, serverUrl, token, onRefresh]);

  const armingLeft = useMemo(() => {
    if (!session || session.status !== 'ARMING') return 0;
    return Math.max(0, Math.ceil((new Date(session.armingExpiresAt).getTime() - nowMs) / 1000));
  }, [session, nowMs]);

  const escalateLeft = useMemo(() => {
    if (!session || session.status !== 'ACTIVE' || !session.escalateAt) return 0;
    return Math.max(0, Math.ceil((new Date(session.escalateAt).getTime() - nowMs) / 1000));
  }, [session, nowMs]);

  const journeyLeft = useMemo(() => {
    if (!journey || journey.status !== 'ACTIVE') return 0;
    return Math.max(0, Math.ceil((new Date(journey.dueAt).getTime() - nowMs) / 1000));
  }, [journey, nowMs]);

  // Combined Call/SMS recipients based on active tier & escalation state
  const activePhoneTargets = useMemo(() => {
    const includeSecondary = Boolean(session?.escalatedAt);
    const list: Array<{ name: string; phone: string; tier: 'primary' | 'secondary' }> = [];
    for (const c of externalContacts) {
      if (c.tier === 'primary' || includeSecondary) {
        list.push({ name: c.fullName, phone: c.phone, tier: c.tier });
      }
    }
    for (const c of trustedContacts) {
      if (c.tier === 'primary' || includeSecondary) {
        list.push({ name: c.fullName, phone: c.phone, tier: c.tier });
      }
    }
    return list;
  }, [externalContacts, trustedContacts, session?.escalatedAt]);

  const mapMarkers: MobileMapMarker[] = useMemo(() => {
    const pts: MobileMapMarker[] = [];
    if (session && session.lastLat !== null && session.lastLng !== null) {
      pts.push({
        id: session.id,
        label: user.fullName,
        lat: session.lastLat,
        lng: session.lastLng,
        color: '#ef4444',
        trajectory: session.trajectory,
      });
      for (const r of session.responders) {
        if (r.responderLat !== null && r.responderLng !== null) {
          pts.push({
            id: r.id,
            label: r.fullName,
            lat: r.responderLat,
            lng: r.responderLng,
            color: '#3b82f6',
          });
        }
      }
    } else {
      pts.push({
        id: user.id,
        label: user.fullName,
        lat,
        lng,
        color: '#64748b',
      });
    }
    return pts;
  }, [session, user, lat, lng]);

  function buildSmsBody(): string {
    if (session?.offlineSmsPayload) return session.offlineSmsPayload;
    const curLat = session?.lastLat ?? lat;
    const curLng = session?.lastLng ?? lng;
    const curBat = session?.lastBattery ?? batteryPct;
    return `SOS! ${user.fullName} needs help. GPS:${curLat.toFixed(5)},${curLng.toFixed(5)} Bat:${curBat}% https://maps.google.com/?q=${curLat.toFixed(5)},${curLng.toFixed(5)}`;
  }

  async function handleTriggerSos() {
    setBusy(true);
    await hapticHeavyTap();
    try {
      const gps = await readDeviceGps();
      const bat = await readDeviceBatteryPct();
      const useLat = gps?.lat ?? lat;
      const useLng = gps?.lng ?? lng;
      setLat(useLat);
      setLng(useLng);
      setBatteryPct(bat);

      await mobileApi.triggerSos(serverUrl, token, {
        lat: useLat,
        lng: useLng,
        batteryPct: bat,
        escalationTimeoutSec: escalationSec,
        simulateMovement,
      });
      await onRefresh();
    } catch (e) {
      Alert.alert('SOS Error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelArming() {
    if (!session) return;
    setBusy(true);
    await hapticWarning();
    try {
      await mobileApi.cancelSos(serverUrl, token, session.id);
      await onRefresh();
    } catch (e) {
      Alert.alert('Cancel Error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleStopSharing() {
    if (!session) return;
    setBusy(true);
    try {
      await mobileApi.stopSharingSos(serverUrl, token, session.id);
      await onRefresh();
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSendSmsNow() {
    const phones = activePhoneTargets.map((t) => t.phone);
    if (phones.length === 0) {
      Alert.alert('No Contacts', 'Add a trusted contact with a real phone number below first.');
      return;
    }
    await sendNativeSms(phones, buildSmsBody());
  }

  async function handleCallPrimary() {
    const primary = activePhoneTargets[0];
    if (!primary) {
      Alert.alert('No Primary Contact', 'Add a trusted contact phone number first.');
      return;
    }
    await callPhoneNumber(primary.phone);
  }

  async function handleToggleOfflineSwitch(nextVal: boolean) {
    onToggleOffline(nextVal);
    if (nextVal && session && isSessionOpen && session.status !== 'ARMING') {
      const phones = activePhoneTargets.map((t) => t.phone);
      if (phones.length > 0) {
        await sendNativeSms(phones, buildSmsBody());
      }
    }
  }

  async function handleAddExternalContact() {
    if (!extName.trim() || !extPhone.trim()) {
      Alert.alert('Missing Info', 'Enter both contact name and phone number.');
      return;
    }
    try {
      await mobileApi.saveExternalContact(serverUrl, token, {
        fullName: extName.trim(),
        phone: extPhone.trim(),
        tier: extTier,
        relationship: 'Phone Test Contact',
      });
      setExtName('');
      setExtPhone('');
      await onRefresh();
    } catch (e) {
      Alert.alert('Contact Error', (e as Error).message);
    }
  }

  async function handleDeleteExternalContact(id: string) {
    try {
      await mobileApi.deleteExternalContact(serverUrl, token, id);
      await onRefresh();
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    }
  }

  async function handleStartJourney() {
    const sec = Math.max(10, Number(journeySec) || 25);
    try {
      await mobileApi.startJourney(serverUrl, token, {
        destinationLabel: destLabel.trim() || 'Destination',
        durationSeconds: sec,
        lat,
        lng,
        batteryPct,
      });
      await onRefresh();
    } catch (e) {
      Alert.alert('Journey Error', (e as Error).message);
    }
  }

  async function handleCheckIn() {
    if (!journey) return;
    try {
      await mobileApi.checkInJourney(serverUrl, token, journey.id);
      await onRefresh();
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    }
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      {/* Native SIM Module Status */}
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>
              {simPerms.nativeModuleAvailable
                ? 'Native Android SIM Mode (APK)'
                : 'Expo Go Mode (Build .apk for Silent SIM)'}
            </Text>
            <Text style={styles.mutedText}>
              {simPerms.nativeModuleAvailable
                ? `SMS: ${simPerms.smsGranted ? 'Granted' : 'Denied'} • Auto-Call: ${simPerms.callGranted ? 'Granted' : 'Denied'}`
                : 'Expo Go blocks silent SEND_SMS & CALL_PHONE. Build APK with EAS to send without opening SMS/Dialer.'}
            </Text>
          </View>
          {simPerms.nativeModuleAvailable && (!simPerms.smsGranted || !simPerms.callGranted) && (
            <TouchableOpacity
              onPress={() => void checkAndRequestSimPermissions().then(setSimPerms)}
              style={styles.miniCallBtn}
            >
              <Text style={styles.miniCallText}>Grant</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Offline Data Drop Switch */}
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>Offline SMS Fallback Mode</Text>
            <Text style={styles.mutedText}>
              Toggle to simulate data drop & auto-open SMS with GPS + Map Link
            </Text>
          </View>
          <Switch value={offlineSimulated} onValueChange={handleToggleOfflineSwitch} />
        </View>
      </View>

      {/* Main SOS Trigger / Guard / Active Controls */}
      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Personal Emergency SOS</Text>
        <Text style={styles.mutedText}>
          Hardware GPS: {lat.toFixed(5)}, {lng.toFixed(5)} • Battery: {batteryPct}%
        </Text>

        {!isSessionOpen ? (
          <View style={styles.centerBox}>
            <TouchableOpacity
              onPress={handleTriggerSos}
              disabled={busy}
              style={styles.sosButton}
              activeOpacity={0.85}
            >
              <Text style={styles.sosText}>SOS</Text>
              <Text style={styles.sosSubText}>5s Cancel Guard</Text>
            </TouchableOpacity>

            <View style={styles.optionsRow}>
              <TouchableOpacity
                onPress={() => setEscalationSec((s) => (s === 10 ? 20 : s === 20 ? 45 : 10))}
                style={styles.pillButton}
              >
                <Text style={styles.pillText}>Escalate: {escalationSec}s (Tap)</Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={() => setSimulateMovement((v) => !v)}
                style={[styles.pillButton, simulateMovement && styles.pillActive]}
              >
                <Text style={styles.pillText}>
                  {simulateMovement ? 'Sim Walk: ON' : 'Real Phone GPS'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : session?.status === 'ARMING' ? (
          <View style={styles.centerBox}>
            <View style={styles.armingBadge}>
              <Text style={styles.armingCount}>{armingLeft}s</Text>
              <Text style={styles.armingLabel}>ARMING SOS</Text>
            </View>
            <Text style={styles.mutedCenter}>
              Responders are NOT notified yet. Cancel if triggered by mistake.
            </Text>
            <TouchableOpacity onPress={handleCancelArming} style={styles.cancelBtn}>
              <Text style={styles.cancelBtnText}>CANCEL SOS NOW</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.activeBox}>
            <View style={styles.rowBetween}>
              <Text style={styles.statusBadge}>{session?.status}</Text>
              {session?.incident && (
                <Text style={styles.clusterBadge}>
                  {session.incident.code} ({session.incident.activeAlertCount} alerts)
                </Text>
              )}
            </View>

            {session?.status === 'ACTIVE' && (
              <Text style={styles.warningText}>
                Auto-escalating to secondary contacts in {escalateLeft}s if unacknowledged
              </Text>
            )}

            {/* Local Native SIM SMS + Call Status */}
            {localSimLogs.length > 0 && (
              <>
                <Text style={styles.subHeader}>Direct Phone SIM Dispatch (No App Popup)</Text>
                {localSimLogs.map((l, idx) => (
                  <View key={`${l.phone}-${l.channel}-${idx}`} style={styles.responderRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.itemTitle}>
                        {l.channel === 'SIM_CALL' ? '📞 Direct Call' : '📲 Silent SIM SMS'} → {l.phone}
                      </Text>
                      <Text style={styles.mutedText}>{l.detail}</Text>
                    </View>
                    <Text
                      style={[
                        styles.miniCallText,
                        {
                          backgroundColor:
                            l.status === 'SENT' || l.status === 'DIALING'
                              ? '#059669'
                              : l.status === 'FALLBACK'
                              ? '#d97706'
                              : '#dc2626',
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: 6,
                        },
                      ]}
                    >
                      {l.status}
                    </Text>
                  </View>
                ))}
              </>
            )}

            {/* Simultaneous Automated Twilio Call & SMS Receipts */}
            <Text style={styles.subHeader}>Automated Simultaneous Call & SMS Dispatch</Text>
            {!session?.dispatchLogs || session.dispatchLogs.length === 0 ? (
              <Text style={styles.mutedText}>
                Dispatching simultaneous Calls & SMS to all primary contacts...
              </Text>
            ) : (
              session.dispatchLogs.map((d, idx) => (
                <View key={`${d.phone}-${d.channel}-${idx}`} style={styles.responderRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.itemTitle}>
                      {d.channel === 'CALL' ? '📞 Call' : '💬 SMS'} → {d.targetName} ({d.phone})
                    </Text>
                    <Text style={styles.mutedText}>{d.detail}</Text>
                  </View>
                  <Text
                    style={[
                      styles.miniCallText,
                      {
                        backgroundColor:
                          d.status === 'SENT'
                            ? '#059669'
                            : d.status === 'FAILED'
                            ? '#dc2626'
                            : '#334155',
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                      },
                    ]}
                  >
                    {d.status}
                  </Text>
                </View>
              ))
            )}

            {/* Offline Cellular Fallback Buttons */}
            <View style={styles.actionGrid}>
              <TouchableOpacity onPress={handleCallPrimary} style={styles.callBtn}>
                <Text style={styles.actionBtnText}>📞 Manual Call</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleSendSmsNow} style={styles.smsBtn}>
                <Text style={styles.actionBtnTextDark}>💬 Offline SMS</Text>
              </TouchableOpacity>
            </View>

            {/* Responders & Live ETA */}
            <Text style={styles.subHeader}>Authorized Responders & ETA</Text>
            {session?.responders.length === 0 ? (
              <Text style={styles.mutedText}>Waiting for responder delivery...</Text>
            ) : (
              session?.responders.map((r) => (
                <View key={r.id} style={styles.responderRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.itemTitle}>
                      {r.fullName} ({r.tierNotified.toUpperCase()})
                    </Text>
                    <Text style={styles.mutedText}>
                      {r.status}
                      {r.distanceMeters !== null ? ` • ${r.distanceMeters}m • ETA ${r.etaSeconds}s` : ''}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => callPhoneNumber(r.phone)}
                    style={styles.miniCallBtn}
                  >
                    <Text style={styles.miniCallText}>Call</Text>
                  </TouchableOpacity>
                </View>
              ))
            )}

            <TouchableOpacity onPress={handleStopSharing} style={styles.resolveBtn}>
              <Text style={styles.actionBtnText}>✓ I'm Safe — Stop Sharing & Resolve</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* Map View */}
      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Live GPS & Trajectory Map</Text>
        <MobileLeafletMap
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
          height={230}
          offlineMode={offlineSimulated}
        />
      </View>

      {/* Safe-Journey Check-In Timer */}
      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Safe-Journey Check-In Timer</Text>
        {journey && journey.status === 'ACTIVE' ? (
          <View style={styles.rowBetween}>
            <View>
              <Text style={styles.itemTitle}>To: {journey.destinationLabel}</Text>
              <Text style={styles.warningText}>{journeyLeft}s left (auto-SOS if missed)</Text>
            </View>
            <TouchableOpacity onPress={handleCheckIn} style={styles.checkInBtn}>
              <Text style={styles.actionBtnText}>I'm Safe</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.inputGroup}>
            <TextInput
              value={destLabel}
              onChangeText={setDestLabel}
              placeholder="Destination label"
              placeholderTextColor="#64748b"
              style={styles.input}
            />
            <View style={styles.rowGap}>
              <TextInput
                value={journeySec}
                onChangeText={setJourneySec}
                keyboardType="numeric"
                placeholder="Seconds (e.g. 25)"
                placeholderTextColor="#64748b"
                style={[styles.input, { flex: 1 }]}
              />
              <TouchableOpacity onPress={handleStartJourney} style={styles.smsBtn}>
                <Text style={styles.actionBtnTextDark}>Start Timer</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>

      {/* Trusted Contacts + Custom Real Phone Contacts */}
      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Trusted Contacts & Real Test Numbers</Text>
        <Text style={styles.mutedText}>
          Add your teammate's real phone number below to test Call & SMS directly from this phone.
        </Text>

        {externalContacts.map((c) => (
          <View key={c.id} style={styles.responderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.itemTitle}>
                {c.fullName} ({c.tier.toUpperCase()})
              </Text>
              <Text style={styles.mutedText}>{c.phone}</Text>
            </View>
            <View style={styles.rowGap}>
              <TouchableOpacity onPress={() => callPhoneNumber(c.phone)} style={styles.miniCallBtn}>
                <Text style={styles.miniCallText}>Call</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => sendNativeSms([c.phone], buildSmsBody())}
                style={styles.miniSmsBtn}
              >
                <Text style={styles.miniSmsText}>SMS</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => handleDeleteExternalContact(c.id)}
                style={styles.miniDelBtn}
              >
                <Text style={styles.miniCallText}>✕</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))}

        {trustedContacts.map((c) => (
          <View key={c.id} style={styles.responderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.itemTitle}>
                {c.fullName} ({c.tier.toUpperCase()} • App Account)
              </Text>
              <Text style={styles.mutedText}>{c.phone}</Text>
            </View>
            <View style={styles.rowGap}>
              <TouchableOpacity onPress={() => callPhoneNumber(c.phone)} style={styles.miniCallBtn}>
                <Text style={styles.miniCallText}>Call</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => sendNativeSms([c.phone], buildSmsBody())}
                style={styles.miniSmsBtn}
              >
                <Text style={styles.miniSmsText}>SMS</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))}

        <View style={styles.divider} />
        <Text style={styles.subHeader}>Add Real Phone Contact</Text>
        <View style={styles.inputGroup}>
          <TextInput
            value={extName}
            onChangeText={setExtName}
            placeholder="Contact Name (e.g. Teammate)"
            placeholderTextColor="#64748b"
            style={styles.input}
          />
          <TextInput
            value={extPhone}
            onChangeText={setExtPhone}
            placeholder="Phone (e.g. +9198XXXXXXXX)"
            placeholderTextColor="#64748b"
            keyboardType="phone-pad"
            style={styles.input}
          />
          <View style={styles.rowGap}>
            <TouchableOpacity
              onPress={() => setExtTier((t) => (t === 'primary' ? 'secondary' : 'primary'))}
              style={[styles.pillButton, { flex: 1 }]}
            >
              <Text style={styles.pillText}>Tier: {extTier.toUpperCase()} (Tap)</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={handleAddExternalContact} style={styles.addBtn}>
              <Text style={styles.actionBtnText}>+ Add Contact</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: '#020617' },
  container: { padding: 14, gap: 14, paddingBottom: 32 },
  card: {
    backgroundColor: '#0f172a',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#1e293b',
    gap: 10,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sectionHeader: { fontSize: 16, fontWeight: '800', color: '#f8fafc' },
  subHeader: { fontSize: 13, fontWeight: '700', color: '#cbd5e1', marginTop: 4 },
  cardTitle: { fontSize: 14, fontWeight: '700', color: '#f8fafc' },
  itemTitle: { fontSize: 14, fontWeight: '700', color: '#ffffff' },
  mutedText: { fontSize: 12, color: '#94a3b8' },
  mutedCenter: { fontSize: 12, color: '#cbd5e1', textAlign: 'center' },
  warningText: { fontSize: 12, color: '#fbbf24', fontWeight: '600' },
  centerBox: { alignItems: 'center', paddingVertical: 12, gap: 14 },
  sosButton: {
    width: 164,
    height: 164,
    borderRadius: 82,
    backgroundColor: '#dc2626',
    borderWidth: 5,
    borderColor: '#fca5a5',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 8,
  },
  sosText: { fontSize: 34, fontWeight: '900', color: '#ffffff', letterSpacing: 2 },
  sosSubText: { fontSize: 12, fontWeight: '600', color: '#fee2e2', marginTop: 2 },
  optionsRow: { flexDirection: 'row', gap: 10, width: '100%' },
  pillButton: {
    flex: 1,
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  pillActive: { borderColor: '#f59e0b', backgroundColor: '#451a03' },
  pillText: { fontSize: 12, fontWeight: '700', color: '#e2e8f0' },
  armingBadge: {
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: '#451a03',
    borderWidth: 4,
    borderColor: '#f59e0b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  armingCount: { fontSize: 38, fontWeight: '900', color: '#fcd34d' },
  armingLabel: { fontSize: 11, fontWeight: '800', color: '#fde68a' },
  cancelBtn: {
    width: '100%',
    backgroundColor: '#f59e0b',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  cancelBtnText: { fontSize: 14, fontWeight: '900', color: '#090d16' },
  activeBox: { gap: 12 },
  statusBadge: {
    backgroundColor: '#7f1d1d',
    color: '#fecaca',
    fontWeight: '800',
    fontSize: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  clusterBadge: { color: '#fcd34d', fontSize: 12, fontWeight: '700' },
  actionGrid: { flexDirection: 'row', gap: 10 },
  callBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  smsBtn: {
    backgroundColor: '#f59e0b',
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 14,
    alignItems: 'center',
    flex: 1,
  },
  resolveBtn: {
    backgroundColor: '#059669',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
  },
  checkInBtn: {
    backgroundColor: '#059669',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  addBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  actionBtnText: { color: '#ffffff', fontWeight: '800', fontSize: 13 },
  actionBtnTextDark: { color: '#090d16', fontWeight: '800', fontSize: 13 },
  responderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#020617',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
    padding: 10,
    gap: 8,
  },
  miniCallBtn: {
    backgroundColor: '#1d4ed8',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  miniSmsBtn: {
    backgroundColor: '#f59e0b',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  miniDelBtn: {
    backgroundColor: '#7f1d1d',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  miniCallText: { color: '#ffffff', fontWeight: '700', fontSize: 11 },
  miniSmsText: { color: '#090d16', fontWeight: '800', fontSize: 11 },
  divider: { height: 1, backgroundColor: '#1e293b', marginVertical: 4 },
  inputGroup: { gap: 8 },
  input: {
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#ffffff',
    fontSize: 13,
  },
});
