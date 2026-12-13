import { useMemo, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { mobileApi } from '../api';
import { MobileLeafletMap, MobileMapCluster, MobileMapMarker } from '../components/MobileLeafletMap';
import { callPhoneNumber } from '../nativeActions';
import { IncidentClusterView, ResponderAlert, UserProfile } from '../types';

interface MapAlertsScreenProps {
  serverUrl: string;
  token: string;
  user: UserProfile;
  alerts: ResponderAlert[];
  incidents: IncidentClusterView[];
  onRefresh: () => Promise<void>;
}

export function MapAlertsScreen({
  serverUrl,
  token,
  user,
  alerts,
  incidents,
  onRefresh,
}: MapAlertsScreenProps) {
  const [subTab, setSubTab] = useState<'alerts' | 'clusters'>('alerts');
  const [busyId, setBusyId] = useState<string | null>(null);

  const markers: MobileMapMarker[] = useMemo(() => {
    const pts: MobileMapMarker[] = [];
    if (user.lastLat !== null && user.lastLng !== null) {
      pts.push({
        id: user.id,
        label: `${user.fullName} (You)`,
        lat: user.lastLat,
        lng: user.lastLng,
        color: '#2563eb',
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

  const clusters: MobileMapCluster[] = useMemo(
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

  async function handleStatus(
    sessionId: string,
    status: 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED'
  ) {
    setBusyId(sessionId);
    try {
      await mobileApi.updateResponderStatus(serverUrl, token, sessionId, status);
      await onRefresh();
    } catch (e) {
      Alert.alert('Update Failed', (e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  const primaryAlert = alerts[0];

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <Text style={styles.pageTitle}>Live Location & Alerts</Text>

      {/* Live Map Card with floating ETA pill */}
      <View style={styles.mapWrap}>
        <MobileLeafletMap markers={markers} clusters={clusters} height={240} />
        {primaryAlert && primaryAlert.distanceMeters !== null && (
          <View style={styles.etaFloatingPill}>
            <Ionicons name="navigate" size={16} color="#EF4444" />
            <Text style={styles.etaText}>
              {(primaryAlert.distanceMeters / 1000).toFixed(2)} km • ~
              {Math.max(1, Math.ceil((primaryAlert.etaSeconds ?? 60) / 60))} min
            </Text>
          </View>
        )}
      </View>

      {/* Segmented Switcher */}
      <View style={styles.segBar}>
        <TouchableOpacity
          onPress={() => setSubTab('alerts')}
          style={[styles.segBtn, subTab === 'alerts' && styles.segBtnActive]}
        >
          <Text style={[styles.segText, subTab === 'alerts' && styles.segTextActive]}>
            Authorized Alerts ({alerts.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setSubTab('clusters')}
          style={[styles.segBtn, subTab === 'clusters' && styles.segBtnActive]}
        >
          <Text style={[styles.segText, subTab === 'clusters' && styles.segTextActive]}>
            Incident Clusters ({incidents.length})
          </Text>
        </TouchableOpacity>
      </View>

      {subTab === 'alerts' ? (
        alerts.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="lock-closed-outline" size={28} color="#94A3B8" />
            <Text style={styles.emptyTitle}>No Authorized Alerts</Text>
            <Text style={styles.subTextCenter}>
              Secondary contacts stay strictly hidden until escalation triggers. Alerts during the
              5s arming guard are also hidden.
            </Text>
          </View>
        ) : (
          alerts.map((a) => (
            <View key={a.sessionId} style={styles.card}>
              <View style={styles.rowBetween}>
                <View>
                  <Text style={styles.cardTitle}>
                    {a.ownerName} • {a.myTier.toUpperCase()}
                  </Text>
                  <Text style={styles.subText}>{a.ownerPhone}</Text>
                </View>
                <View style={styles.statusBadge}>
                  <Text style={styles.statusBadgeText}>{a.status}</Text>
                </View>
              </View>

              {a.incidentCode && (
                <View style={styles.clusterPill}>
                  <Text style={styles.clusterPillText}>Cluster {a.incidentCode}</Text>
                </View>
              )}

              <Text style={styles.metricLine}>
                Battery {a.lastBattery ?? '--'}% • Distance{' '}
                {a.distanceMeters !== null ? `${a.distanceMeters}m` : '--'} • ETA{' '}
                {a.etaSeconds !== null ? `${a.etaSeconds}s` : '--'}
              </Text>

              <View style={styles.rowGap}>
                <TouchableOpacity
                  onPress={() => void handleStatus(a.sessionId, 'ACKNOWLEDGED')}
                  disabled={busyId === a.sessionId}
                  style={[styles.btn, styles.btnSky]}
                >
                  <Text style={styles.btnWhiteText}>Acknowledge</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => void handleStatus(a.sessionId, 'EN_ROUTE')}
                  disabled={busyId === a.sessionId}
                  style={[styles.btn, styles.btnAmber]}
                >
                  <Text style={styles.btnWhiteText}>En Route</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => void handleStatus(a.sessionId, 'RESOLVED')}
                  disabled={busyId === a.sessionId}
                  style={[styles.btn, styles.btnGreen]}
                >
                  <Text style={styles.btnWhiteText}>Resolve</Text>
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                onPress={() => void callPhoneNumber(a.ownerPhone)}
                style={styles.callFullBtn}
              >
                <Ionicons name="call" size={16} color="#FFFFFF" />
                <Text style={styles.btnWhiteText}>Call {a.ownerName}</Text>
              </TouchableOpacity>
            </View>
          ))
        )
      ) : incidents.length === 0 ? (
        <View style={styles.emptyCard}>
          <Ionicons name="layers-outline" size={28} color="#94A3B8" />
          <Text style={styles.emptyTitle}>No Clustered Incidents</Text>
          <Text style={styles.subTextCenter}>
            Nearby simultaneous SOS alerts group automatically around a representative incident
            centroid.
          </Text>
        </View>
      ) : (
        incidents.map((inc) => (
          <View key={inc.id} style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.clusterCode}>{inc.code}</Text>
              <View style={styles.statusBadge}>
                <Text style={styles.statusBadgeText}>
                  {inc.status} • {inc.activeAlertCount} alerts
                </Text>
              </View>
            </View>
            <Text style={styles.subText}>
              Centroid: {inc.centroidLat.toFixed(5)}, {inc.centroidLng.toFixed(5)} • Radius{' '}
              {inc.radiusMeters}m
            </Text>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: '#F8FAFC' },
  container: { padding: 18, gap: 14, paddingBottom: 28 },
  pageTitle: { fontSize: 20, fontWeight: '800', color: '#0F172A' },
  mapWrap: { position: 'relative' },
  etaFloatingPill: {
    position: 'absolute',
    top: 12,
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 7,
    elevation: 4,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  etaText: { fontSize: 12, fontWeight: '800', color: '#0F172A' },
  segBar: {
    flexDirection: 'row',
    backgroundColor: '#E2E8F0',
    borderRadius: 14,
    padding: 4,
  },
  segBtn: { flex: 1, paddingVertical: 9, borderRadius: 10, alignItems: 'center' },
  segBtnActive: { backgroundColor: '#FFFFFF', elevation: 1 },
  segText: { fontSize: 12, fontWeight: '700', color: '#64748B' },
  segTextActive: { color: '#EF4444' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 26,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  rowGap: { flexDirection: 'row', gap: 8 },
  cardTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' },
  subText: { fontSize: 12, color: '#64748B' },
  subTextCenter: { fontSize: 12, color: '#64748B', textAlign: 'center' },
  statusBadge: {
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statusBadgeText: { fontSize: 11, fontWeight: '800', color: '#DC2626' },
  clusterPill: {
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    alignSelf: 'flex-start',
  },
  clusterPillText: { fontSize: 11, fontWeight: '700', color: '#B45309' },
  clusterCode: { fontSize: 16, fontWeight: '900', color: '#EF4444' },
  metricLine: { fontSize: 13, fontWeight: '700', color: '#334155' },
  btn: { flex: 1, paddingVertical: 10, borderRadius: 10, alignItems: 'center' },
  btnSky: { backgroundColor: '#2563EB' },
  btnAmber: { backgroundColor: '#F59E0B' },
  btnGreen: { backgroundColor: '#10B981' },
  callFullBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#EF4444',
    paddingVertical: 11,
    borderRadius: 12,
  },
  btnWhiteText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
});
