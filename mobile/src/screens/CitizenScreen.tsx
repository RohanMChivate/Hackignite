import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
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
  alertCount: number;
  offlineSimulated: boolean;
  onToggleOffline: (val: boolean) => void;
  onOpenAlerts: () => void;
  onOpenContacts: () => void;
  onRefresh: () => Promise<void>;
}

const NEARBY_SERVICES = {
  Hospitals: [
    { name: 'City Care Hospital', rating: '4.6', distance: '1.2 km', phone: '+918362221100' },
    { name: 'Apollo Hospital Hubballi', rating: '4.4', distance: '2.1 km', phone: '+918362223344' },
    { name: 'Sanjeevani Medical Center', rating: '4.2', distance: '3.5 km', phone: '+918362225566' },
  ],
  Police: [
    { name: 'Vidyanagar Police Station', rating: '4.5', distance: '0.9 km', phone: '+918362233100' },
    { name: 'Campus Security Desk', rating: '4.8', distance: '0.2 km', phone: '+918362233200' },
  ],
  Ambulance: [
    { name: 'Campus Rapid Ambulance', rating: '4.9', distance: '0.4 km', phone: '+918362244108' },
    { name: 'RedCross Med Unit', rating: '4.5', distance: '1.8 km', phone: '+918362244200' },
  ],
} as const;

export function CitizenScreen({
  serverUrl,
  token,
  user,
  trustedContacts,
  externalContacts,
  session,
  journey,
  alertCount,
  offlineSimulated,
  onToggleOffline,
  onOpenAlerts,
  onOpenContacts,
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

  // Nearby Services Modal
  const [servicesModalVisible, setServicesModalVisible] = useState(false);
  const [serviceCategory, setServiceCategory] = useState<'Hospitals' | 'Police' | 'Ambulance'>('Hospitals');

  // Safe Journey inputs
  const [destLabel, setDestLabel] = useState('Hostel Block B');
  const [journeyMinutes, setJourneyMinutes] = useState('1');

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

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
    }, 6000);
    return () => clearInterval(timer);
  }, [session, isSessionOpen, offlineSimulated, simulateMovement, serverUrl, token, onRefresh]);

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
  }, [session, isSessionOpen, externalContacts, trustedContacts, lat, lng, batteryPct, user.fullName]);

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
    return Math.max(0, Math.ceil((new Date(journey.expiresAt).getTime() - nowMs) / 1000));
  }, [journey, nowMs]);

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
            color: '#2563eb',
          });
        }
      }
    } else {
      pts.push({
        id: user.id,
        label: user.fullName,
        lat,
        lng,
        color: '#2563eb',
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

  async function handleStartJourney() {
    const mins = Math.max(0.25, Number(journeyMinutes) || 1);
    try {
      await mobileApi.startJourney(serverUrl, token, {
        destinationLabel: destLabel.trim() || 'Destination',
        expectedMinutes: mins,
        lat,
        lng,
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

  const firstName = user.fullName.split(' ')[0] || 'Friend';

  // Active / Arming Full-Focus Emergency Experience (matches right phone in reference image)
  if (isSessionOpen && session) {
    const isArming = session.status === 'ARMING';
    const secDisplay = isArming ? armingLeft : escalateLeft;
    const formattedClock = `00:${String(secDisplay).padStart(2, '0')}`;

    return (
      <ScrollView style={styles.sosActiveBg} contentContainerStyle={styles.sosActiveContainer}>
        <View style={styles.sosBannerTop}>
          <View style={styles.sosBannerIconCircle}>
            <Ionicons name="warning" size={44} color="#FFFFFF" />
          </View>
          <Text style={styles.sosActivatedTitle}>
            {isArming ? 'Arming SOS Alert...' : 'SOS Activated!'}
          </Text>
          <Text style={styles.sosActivatedSub}>
            {isArming
              ? 'Responders are NOT notified yet. Tap Cancel if accidental.'
              : 'Alerting your emergency contacts via phone SIM & live map...'}
          </Text>
        </View>

        <View style={styles.sosWhiteSheet}>
          {/* Live Location Shared Card */}
          <View style={styles.liveCard}>
            <View style={styles.rowBetween}>
              <View style={styles.rowGap}>
                <View style={styles.redPinBadge}>
                  <Ionicons name="location" size={16} color="#EF4444" />
                </View>
                <View>
                  <Text style={styles.cardHeading}>Live Location Shared</Text>
                  <Text style={styles.subText}>
                    {isArming ? 'Waiting 5s guard...' : `Real-time tracking on • Bat ${session.lastBattery ?? batteryPct}%`}
                  </Text>
                </View>
              </View>
              <Text style={styles.statusChip}>{session.status}</Text>
            </View>

            <MobileLeafletMap markers={mapMarkers} height={155} offlineMode={offlineSimulated} />
          </View>

          {/* Countdown Ring Card */}
          <View style={styles.countdownCard}>
            <View style={styles.countdownRing}>
              <Text style={styles.countdownDigits}>{formattedClock}</Text>
            </View>
            <Text style={styles.countdownCaption}>
              {isArming
                ? `Alert dispatches in ${armingLeft} sec`
                : session.status === 'ACTIVE'
                ? `Auto-escalating to secondary contacts in ${escalateLeft} sec`
                : `Incident ${session.incidentCode || 'Active'} • Tracking live`}
            </Text>

            {isArming ? (
              <TouchableOpacity onPress={handleCancelArming} disabled={busy} style={styles.cancelOutlineBtn}>
                <Text style={styles.cancelOutlineText}>Cancel Alert</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity onPress={handleStopSharing} disabled={busy} style={styles.resolveSolidBtn}>
                <Text style={styles.resolveSolidText}>I'm Safe — Stop Sharing</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Direct Native SIM Dispatch Status */}
          {!isArming && localSimLogs.length > 0 && (
            <View style={styles.sectionCard}>
              <Text style={styles.sectionLabel}>Direct Phone SIM Dispatch</Text>
              {localSimLogs.map((l, idx) => (
                <View key={`${l.phone}-${l.channel}-${idx}`} style={styles.dispatchRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.itemBold}>
                      {l.channel === 'SIM_CALL' ? 'Direct Call' : 'Silent SIM SMS'} • {l.phone}
                    </Text>
                    <Text style={styles.subText}>{l.detail}</Text>
                  </View>
                  <View
                    style={[
                      styles.pillTag,
                      l.status === 'SENT' || l.status === 'DIALING'
                        ? styles.pillGreen
                        : styles.pillAmber,
                    ]}
                  >
                    <Text
                      style={[
                        styles.pillTagText,
                        l.status === 'SENT' || l.status === 'DIALING'
                          ? styles.pillGreenText
                          : styles.pillAmberText,
                      ]}
                    >
                      {l.status}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          )}

          {/* Authorized Responders & Live ETA */}
          {!isArming && (
            <View style={styles.sectionCard}>
              <Text style={styles.sectionLabel}>Trusted Responders & ETA</Text>
              {session.responders.length === 0 ? (
                <Text style={styles.subText}>Notifying authorized responder accounts...</Text>
              ) : (
                session.responders.map((r) => (
                  <View key={r.id} style={styles.dispatchRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.itemBold}>
                        {r.fullName} ({r.tierNotified.toUpperCase()})
                      </Text>
                      <Text style={styles.subText}>
                        {r.status}
                        {r.distanceMeters !== null ? ` • ${r.distanceMeters}m • ETA ${r.etaSeconds}s` : ''}
                      </Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => void callPhoneNumber(r.phone)}
                      style={styles.iconCircleBtn}
                    >
                      <Ionicons name="call" size={16} color="#EF4444" />
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </View>
          )}

          {/* Quick Fallback Row */}
          {!isArming && (
            <View style={styles.rowGap}>
              <TouchableOpacity
                onPress={() => {
                  const first = activePhoneTargets[0];
                  if (first) void callPhoneNumber(first.phone);
                  else onOpenContacts();
                }}
                style={[styles.secondaryActionBtn, { flex: 1 }]}
              >
                <Ionicons name="call-outline" size={16} color="#0F172A" />
                <Text style={styles.secondaryActionText}>Call Contact</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  const phones = activePhoneTargets.map((t) => t.phone);
                  void sendNativeSms(phones, buildSmsBody());
                }}
                style={[styles.secondaryActionBtn, { flex: 1 }]}
              >
                <Ionicons name="chatbubble-outline" size={16} color="#0F172A" />
                <Text style={styles.secondaryActionText}>Fallback SMS</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </ScrollView>
    );
  }

  // Idle Home Screen (matches main Home screen in reference image)
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      {/* Greeting Header */}
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.greetingTitle}>Hi {firstName} 👋</Text>
          <Text style={styles.greetingSub}>Stay safe. We're here to help.</Text>
        </View>
        <TouchableOpacity onPress={onOpenAlerts} style={styles.bellBtn}>
          <Ionicons name="notifications-outline" size={22} color="#0F172A" />
          {alertCount > 0 && <View style={styles.bellDot} />}
        </TouchableOpacity>
      </View>

      {/* Embedded Live Map Card */}
      <View style={styles.mapCard}>
        <MobileLeafletMap markers={mapMarkers} height={175} offlineMode={offlineSimulated} />
      </View>

      {/* Center Red SOS Trigger with Soft Rose Halo */}
      <View style={styles.sosCenterWrap}>
        <View style={styles.sosOuterHalo}>
          <View style={styles.sosInnerHalo}>
            <TouchableOpacity
              onPress={handleTriggerSos}
              disabled={busy}
              activeOpacity={0.88}
              style={styles.sosCircleBtn}
            >
              <Ionicons name="warning" size={30} color="#FFFFFF" />
              <Text style={styles.sosBigText}>SOS</Text>
              <Text style={styles.sosSmallSub}>Tap for 5s Guard</Text>
            </TouchableOpacity>
          </View>
        </View>

        <TouchableOpacity onPress={onOpenContacts} style={styles.locationPill}>
          <View style={styles.greenDot} />
          <Text style={styles.locationPillText}>
            {simPerms.nativeModuleAvailable && simPerms.smsGranted && simPerms.callGranted
              ? 'SIM Auto-SMS & Call Ready'
              : 'Your location is ready'}
          </Text>
          <Ionicons name="chevron-forward" size={14} color="#64748B" />
        </TouchableOpacity>
      </View>

      {/* Quick Access Section */}
      <View style={styles.quickHeader}>
        <Text style={styles.quickTitle}>Quick Access</Text>
        <TouchableOpacity onPress={() => setServicesModalVisible(true)}>
          <Text style={styles.seeAllText}>See all →</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.quickGrid}>
        <TouchableOpacity
          onPress={() => {
            setServiceCategory('Hospitals');
            setServicesModalVisible(true);
          }}
          style={styles.quickCard}
        >
          <View style={[styles.quickIconCircle, { backgroundColor: '#FEE2E2' }]}>
            <Ionicons name="medkit" size={22} color="#EF4444" />
          </View>
          <Text style={styles.quickCardLabel}>Hospitals</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => {
            setServiceCategory('Police');
            setServicesModalVisible(true);
          }}
          style={styles.quickCard}
        >
          <View style={[styles.quickIconCircle, { backgroundColor: '#DBEAFE' }]}>
            <Ionicons name="shield-checkmark" size={22} color="#2563EB" />
          </View>
          <Text style={styles.quickCardLabel}>Police</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => {
            setServiceCategory('Ambulance');
            setServicesModalVisible(true);
          }}
          style={styles.quickCard}
        >
          <View style={[styles.quickIconCircle, { backgroundColor: '#FFEDD5' }]}>
            <Ionicons name="car" size={22} color="#EA580C" />
          </View>
          <Text style={styles.quickCardLabel}>Ambulance</Text>
        </TouchableOpacity>
      </View>

      {/* Safe-Journey Check-In Timer */}
      <View style={styles.sectionCard}>
        <View style={styles.rowBetween}>
          <Text style={styles.sectionLabel}>Safe-Journey Check-In</Text>
          <Text style={styles.subText}>Auto-SOS if missed</Text>
        </View>
        {journey && journey.status === 'ACTIVE' ? (
          <View style={styles.rowBetween}>
            <View>
              <Text style={styles.itemBold}>To: {journey.destinationLabel}</Text>
              <Text style={styles.warningText}>{journeyLeft}s remaining</Text>
            </View>
            <TouchableOpacity onPress={handleCheckIn} style={styles.greenBtn}>
              <Text style={styles.greenBtnText}>I'm Safe</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.rowGap}>
            <TextInput
              value={destLabel}
              onChangeText={setDestLabel}
              placeholder="Destination"
              placeholderTextColor="#94A3B8"
              style={[styles.lightInput, { flex: 2 }]}
            />
            <TextInput
              value={journeyMinutes}
              onChangeText={setJourneyMinutes}
              keyboardType="numeric"
              placeholder="Min"
              placeholderTextColor="#94A3B8"
              style={[styles.lightInput, { flex: 0.7, textAlign: 'center' }]}
            />
            <TouchableOpacity onPress={handleStartJourney} style={styles.redSmallBtn}>
              <Text style={styles.redSmallBtnText}>Start</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* Compact Demo / Offline Controls */}
      <View style={styles.sectionCard}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1 }}>
            <Text style={styles.itemBold}>Offline Data Drop Mode</Text>
            <Text style={styles.subText}>Simulate network drop (uses SIM SMS payload)</Text>
          </View>
          <Switch
            value={offlineSimulated}
            onValueChange={onToggleOffline}
            trackColor={{ false: '#E2E8F0', true: '#FCA5A5' }}
            thumbColor={offlineSimulated ? '#EF4444' : '#FFFFFF'}
          />
        </View>

        <View style={[styles.rowGap, { marginTop: 6 }]}>
          <TouchableOpacity
            onPress={() => setEscalationSec((s) => (s === 10 ? 20 : s === 20 ? 45 : 10))}
            style={styles.metaPill}
          >
            <Text style={styles.metaPillText}>Escalate: {escalationSec}s</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setSimulateMovement((v) => !v)}
            style={[styles.metaPill, simulateMovement && styles.metaPillActive]}
          >
            <Text style={[styles.metaPillText, simulateMovement && { color: '#DC2626' }]}>
              {simulateMovement ? 'Sim Walk: ON' : 'Real GPS'}
            </Text>
          </TouchableOpacity>
          {simPerms.nativeModuleAvailable && (!simPerms.smsGranted || !simPerms.callGranted) && (
            <TouchableOpacity
              onPress={() => void checkAndRequestSimPermissions().then(setSimPerms)}
              style={[styles.metaPill, { borderColor: '#EF4444', backgroundColor: '#FEF2F2' }]}
            >
              <Text style={[styles.metaPillText, { color: '#DC2626' }]}>Grant SIM</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Nearby Emergency Services Modal (matches bottom-2nd phone in reference image) */}
      <Modal
        visible={servicesModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setServicesModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.rowBetween}>
              <Text style={styles.modalTitle}>Nearby Emergency Services</Text>
              <TouchableOpacity onPress={() => setServicesModalVisible(false)}>
                <Ionicons name="close" size={24} color="#0F172A" />
              </TouchableOpacity>
            </View>

            <View style={styles.catRow}>
              {(['Hospitals', 'Police', 'Ambulance'] as const).map((cat) => (
                <TouchableOpacity
                  key={cat}
                  onPress={() => setServiceCategory(cat)}
                  style={[styles.catPill, serviceCategory === cat && styles.catPillActive]}
                >
                  <Text
                    style={[
                      styles.catPillText,
                      serviceCategory === cat && styles.catPillTextActive,
                    ]}
                  >
                    {cat}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {NEARBY_SERVICES[serviceCategory].map((item) => (
              <View key={item.name} style={styles.serviceCard}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.itemBold}>{item.name}</Text>
                  <Text style={styles.subText}>
                    ★ {item.rating} • {item.distance}
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => void callPhoneNumber(item.phone)}
                  style={styles.serviceCallBtn}
                >
                  <Ionicons name="call" size={14} color="#EF4444" />
                  <Text style={styles.serviceCallText}>Call</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: '#F8FAFC' },
  container: { padding: 18, gap: 14, paddingBottom: 28 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  greetingTitle: { fontSize: 22, fontWeight: '800', color: '#0F172A' },
  greetingSub: { fontSize: 13, color: '#64748B', marginTop: 2 },
  bellBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellDot: {
    position: 'absolute',
    top: 9,
    right: 10,
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#EF4444',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  mapCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 4,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    elevation: 2,
  },
  sosCenterWrap: { alignItems: 'center', paddingVertical: 6, gap: 12 },
  sosOuterHalo: {
    width: 196,
    height: 196,
    borderRadius: 98,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosInnerHalo: {
    width: 168,
    height: 168,
    borderRadius: 84,
    backgroundColor: '#FECACA',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosCircleBtn: {
    width: 144,
    height: 144,
    borderRadius: 72,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 6,
  },
  sosBigText: { color: '#FFFFFF', fontSize: 30, fontWeight: '900', letterSpacing: 1.5, marginTop: 2 },
  sosSmallSub: { color: '#FEE2E2', fontSize: 11, fontWeight: '600' },
  locationPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  greenDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#10B981' },
  locationPillText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  quickHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  quickTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  seeAllText: { fontSize: 13, fontWeight: '700', color: '#EF4444' },
  quickGrid: { flexDirection: 'row', gap: 10 },
  quickCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    elevation: 1,
  },
  quickIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickCardLabel: { fontSize: 12, fontWeight: '700', color: '#0F172A' },
  sectionCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  sectionLabel: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  itemBold: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  subText: { fontSize: 12, color: '#64748B' },
  warningText: { fontSize: 12, fontWeight: '700', color: '#EF4444', marginTop: 2 },
  lightInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    color: '#0F172A',
  },
  redSmallBtn: {
    backgroundColor: '#EF4444',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  redSmallBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
  greenBtn: {
    backgroundColor: '#10B981',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  greenBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
  metaPill: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    paddingVertical: 8,
    alignItems: 'center',
  },
  metaPillActive: { borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' },
  metaPillText: { fontSize: 11, fontWeight: '700', color: '#475569' },

  // Active SOS Gradient View
  sosActiveBg: { flex: 1, backgroundColor: '#EF4444' },
  sosActiveContainer: { paddingBottom: 30 },
  sosBannerTop: { alignItems: 'center', paddingTop: 20, paddingHorizontal: 20, paddingBottom: 22 },
  sosBannerIconCircle: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  sosActivatedTitle: { fontSize: 26, fontWeight: '900', color: '#FFFFFF' },
  sosActivatedSub: { fontSize: 13, color: '#FEE2E2', textAlign: 'center', marginTop: 4 },
  sosWhiteSheet: {
    backgroundColor: '#F8FAFC',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    padding: 18,
    gap: 14,
  },
  liveCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  redPinBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardHeading: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  statusChip: {
    backgroundColor: '#FEE2E2',
    color: '#DC2626',
    fontSize: 11,
    fontWeight: '800',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  countdownCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 18,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  countdownRing: {
    width: 84,
    height: 84,
    borderRadius: 42,
    borderWidth: 4,
    borderColor: '#EF4444',
    backgroundColor: '#FEF2F2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  countdownDigits: { fontSize: 22, fontWeight: '900', color: '#DC2626' },
  countdownCaption: { fontSize: 12, color: '#64748B', textAlign: 'center' },
  cancelOutlineBtn: {
    width: '100%',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#EF4444',
    backgroundColor: '#FFFFFF',
    paddingVertical: 13,
    alignItems: 'center',
  },
  cancelOutlineText: { color: '#EF4444', fontWeight: '800', fontSize: 14 },
  resolveSolidBtn: {
    width: '100%',
    borderRadius: 12,
    backgroundColor: '#10B981',
    paddingVertical: 14,
    alignItems: 'center',
  },
  resolveSolidText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
  dispatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 10,
    gap: 8,
  },
  pillTag: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  pillGreen: { backgroundColor: '#DCFCE7' },
  pillAmber: { backgroundColor: '#FEF3C7' },
  pillTagText: { fontSize: 10, fontWeight: '800' },
  pillGreenText: { color: '#15803D' },
  pillAmberText: { color: '#B45309' },
  iconCircleBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 12,
  },
  secondaryActionText: { fontSize: 13, fontWeight: '700', color: '#0F172A' },

  // Nearby Services Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.45)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    gap: 12,
    maxHeight: '78%',
  },
  modalTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A' },
  catRow: { flexDirection: 'row', gap: 8 },
  catPill: {
    flex: 1,
    borderRadius: 999,
    paddingVertical: 8,
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
  },
  catPillActive: { backgroundColor: '#EF4444' },
  catPillText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  catPillTextActive: { color: '#FFFFFF' },
  serviceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  serviceCallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEE2E2',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  serviceCallText: { fontSize: 12, fontWeight: '800', color: '#EF4444' },
});
