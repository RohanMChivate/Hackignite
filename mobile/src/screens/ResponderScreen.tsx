import { useMemo, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { mobileApi } from '../api';
import { MobileLeafletMap, MobileMapCluster, MobileMapMarker } from '../components/MobileLeafletMap';
import { callPhoneNumber, readDeviceGps } from '../nativeActions';
import { ResponderAlert, UserProfile } from '../types';

interface ResponderScreenProps {
  serverUrl: string;
  token: string;
  user: UserProfile;
  alerts: ResponderAlert[];
  onRefresh: () => Promise<void>;
}

export function ResponderScreen({
  serverUrl,
  token,
  user,
  alerts,
  onRefresh,
}: ResponderScreenProps) {
  const [busyId, setBusyId] = useState<string | null>(null);

  const markers: MobileMapMarker[] = useMemo(() => {
    const pts: MobileMapMarker[] = [];
    if (user.lastLat !== null && user.lastLng !== null) {
      pts.push({
        id: user.id,
        label: `${user.fullName} (You)`,
        lat: user.lastLat,
        lng: user.lastLng,
        color: '#3b82f6',
      });
    }
    for (const a of alerts) {
      if (a.isSharingLive && a.lastLat !== null && a.lastLng !== null) {
        pts.push({
          id: a.sessionId,
          label: `${a.ownerName} (${a.lastBattery ?? '?'}%)`,
          lat: a.lastLat,
          lng: a.lastLng,
          color: a.ownerColor || '#ef4444',
          trajectory: a.trajectory,
        });
      }
    }
    return pts;
  }, [alerts, user]);

  const clusters: MobileMapCluster[] = useMemo(() => {
    const seen = new Map<string, MobileMapCluster>();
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

  async function handleStatus(
    sessionId: string,
    status: 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED'
  ) {
    setBusyId(sessionId);
    try {
      const gps = await readDeviceGps();
      await mobileApi.updateResponderStatus(serverUrl, token, sessionId, {
        status,
        responderLat: gps?.lat ?? user.lastLat ?? undefined,
        responderLng: gps?.lng ?? user.lastLng ?? undefined,
      });
      await onRefresh();
    } catch (e) {
      Alert.alert('Update Failed', (e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <Text style={styles.sectionHeader}>Authorized Responder Feed</Text>
          <Text style={styles.badge}>{alerts.length} visible</Text>
        </View>
        <Text style={styles.mutedText}>
          PostgreSQL RLS enforces strict per-user & post-escalation visibility.
        </Text>
      </View>

      {alerts.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No Authorized Alerts</Text>
          <Text style={styles.mutedCenter}>
            Secondary responders stay locked out until escalation triggers. Alerts during the 5s
            cancel guard are also hidden.
          </Text>
        </View>
      ) : (
        alerts.map((a) => (
          <View key={a.sessionId} style={styles.card}>
            <View style={styles.rowBetween}>
              <View>
                <Text style={styles.itemTitle}>
                  {a.ownerName} ({a.myTier.toUpperCase()})
                </Text>
                <Text style={styles.mutedText}>{a.ownerPhone}</Text>
              </View>
              <Text style={styles.statusBadge}>{a.status}</Text>
            </View>

            {a.incident && (
              <Text style={styles.clusterBanner}>
                Incident {a.incident.code} • {a.incident.activeAlertCount} total alerts in area
              </Text>
            )}

            {a.isSharingLive ? (
              <>
                <Text style={styles.telemetryText}>
                  Bat: {a.lastBattery ?? '--'}% • Dist:{' '}
                  {a.distanceMeters !== null ? `${a.distanceMeters}m` : '--'} • ETA:{' '}
                  {a.etaSeconds !== null ? `${a.etaSeconds}s` : '--'}
                </Text>
                <View style={styles.actionRow}>
                  <TouchableOpacity
                    onPress={() => handleStatus(a.sessionId, 'ACKNOWLEDGED')}
                    disabled={busyId === a.sessionId}
                    style={[styles.btn, styles.btnAck]}
                  >
                    <Text style={styles.btnText}>Acknowledge</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => handleStatus(a.sessionId, 'EN_ROUTE')}
                    disabled={busyId === a.sessionId}
                    style={[styles.btn, styles.btnRoute]}
                  >
                    <Text style={styles.btnTextDark}>En Route</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => handleStatus(a.sessionId, 'RESOLVED')}
                    disabled={busyId === a.sessionId}
                    style={[styles.btn, styles.btnResolve]}
                  >
                    <Text style={styles.btnText}>Resolve</Text>
                  </TouchableOpacity>
                </View>
                <TouchableOpacity
                  onPress={() => callPhoneNumber(a.ownerPhone)}
                  style={styles.callBtn}
                >
                  <Text style={styles.btnText}>📞 Call {a.ownerName}</Text>
                </TouchableOpacity>
              </>
            ) : (
              <Text style={styles.mutedText}>
                Live location sharing revoked (session stopped or resolved).
              </Text>
            )}
          </View>
        ))
      )}

      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Authorized Responder Map</Text>
        <MobileLeafletMap markers={markers} clusters={clusters} height={260} />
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
  emptyCard: {
    backgroundColor: '#0f172a',
    borderRadius: 16,
    padding: 24,
    borderWidth: 1,
    borderColor: '#1e293b',
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: '#e2e8f0' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionHeader: { fontSize: 16, fontWeight: '800', color: '#f8fafc' },
  itemTitle: { fontSize: 15, fontWeight: '800', color: '#ffffff' },
  mutedText: { fontSize: 12, color: '#94a3b8' },
  mutedCenter: { fontSize: 12, color: '#94a3b8', textAlign: 'center' },
  badge: {
    backgroundColor: '#1e293b',
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statusBadge: {
    backgroundColor: '#7f1d1d',
    color: '#fecaca',
    fontSize: 11,
    fontWeight: '800',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  clusterBanner: {
    backgroundColor: '#451a03',
    color: '#fde68a',
    fontSize: 12,
    fontWeight: '700',
    padding: 8,
    borderRadius: 8,
  },
  telemetryText: { fontSize: 13, fontWeight: '700', color: '#e2e8f0' },
  actionRow: { flexDirection: 'row', gap: 8 },
  btn: { flex: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  btnAck: { backgroundColor: '#0284c7' },
  btnRoute: { backgroundColor: '#f59e0b' },
  btnResolve: { backgroundColor: '#059669' },
  callBtn: {
    backgroundColor: '#1d4ed8',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  btnText: { color: '#ffffff', fontWeight: '800', fontSize: 12 },
  btnTextDark: { color: '#090d16', fontWeight: '800', fontSize: 12 },
});
