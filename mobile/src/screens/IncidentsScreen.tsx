import { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { MobileLeafletMap, MobileMapCluster, MobileMapMarker } from '../components/MobileLeafletMap';
import { IncidentClusterView } from '../types';

interface IncidentsScreenProps {
  incidents: IncidentClusterView[];
}

export function IncidentsScreen({ incidents }: IncidentsScreenProps) {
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

  const markers: MobileMapMarker[] = useMemo(() => {
    const pts: MobileMapMarker[] = [];
    for (const inc of incidents) {
      for (const a of inc.authorizedAlerts) {
        if (a.lat !== null && a.lng !== null) {
          pts.push({
            id: a.sessionId,
            label: `${a.userName} (${a.status})`,
            lat: a.lat,
            lng: a.lng,
            color: a.avatarColor || '#ef4444',
          });
        }
      }
    }
    return pts;
  }, [incidents]);

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Multi-User Clustered Incidents</Text>
        <Text style={styles.mutedText}>
          Nearby simultaneous SOS alerts group into one representative incident while preserving
          per-user authorization & privacy boundaries.
        </Text>
      </View>

      {incidents.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.mutedText}>
            No active clusters visible. Open the Sim tab to spawn a multi-user cluster!
          </Text>
        </View>
      ) : (
        incidents.map((inc) => (
          <View key={inc.id} style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.codeText}>{inc.code}</Text>
              <Text style={styles.badge}>
                {inc.status} • {inc.activeAlertCount} alerts
              </Text>
            </View>
            <Text style={styles.mutedText}>
              Centroid: {inc.centroidLat.toFixed(5)}, {inc.centroidLng.toFixed(5)}
            </Text>
            {inc.redactedAlertCount > 0 && (
              <Text style={styles.redactedBanner}>
                {inc.redactedAlertCount} private alert(s) in this cluster are redacted by RLS.
              </Text>
            )}
            {inc.authorizedAlerts.map((a) => (
              <View key={a.sessionId} style={styles.alertRow}>
                <Text style={styles.alertName}>{a.userName}</Text>
                <Text style={styles.alertStatus}>{a.status}</Text>
              </View>
            ))}
          </View>
        ))
      )}

      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Cluster Map</Text>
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
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionHeader: { fontSize: 16, fontWeight: '800', color: '#f8fafc' },
  codeText: { fontSize: 16, fontWeight: '900', color: '#fcd34d' },
  mutedText: { fontSize: 12, color: '#94a3b8' },
  badge: {
    backgroundColor: '#7f1d1d',
    color: '#fecaca',
    fontSize: 11,
    fontWeight: '800',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  redactedBanner: {
    backgroundColor: '#1e293b',
    color: '#fbbf24',
    fontSize: 12,
    padding: 8,
    borderRadius: 8,
  },
  alertRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#020617',
    padding: 10,
    borderRadius: 10,
  },
  alertName: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
  alertStatus: { color: '#cbd5e1', fontWeight: '700', fontSize: 12 },
});
