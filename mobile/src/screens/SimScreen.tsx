import { useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { mobileApi } from '../api';
import { DemoAccount } from '../types';

interface SimScreenProps {
  serverUrl: string;
  token: string;
  demoAccounts: DemoAccount[];
  currentUserId: string;
  onSwitchAccount: (email: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function SimScreen({
  serverUrl,
  token,
  demoAccounts,
  currentUserId,
  onSwitchAccount,
  onRefresh,
}: SimScreenProps) {
  const [busy, setBusy] = useState(false);

  async function runSim(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      await onRefresh();
      Alert.alert('Simulation Updated', label);
    } catch (e) {
      Alert.alert('Simulation Error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Hackathon Simulator</Text>
        <Text style={styles.mutedText}>
          Trigger simultaneous moving SOS alerts, test escalation, or reset demo state.
        </Text>

        <TouchableOpacity
          onPress={() =>
            runSim('Spawned Aarav + Diya clustered SOS alerts!', () =>
              mobileApi.simSpawnCluster(serverUrl, token, 15)
            )
          }
          disabled={busy}
          style={[styles.btn, styles.btnRed]}
        >
          <Text style={styles.btnText}>1. Spawn Clustered Multi-User SOS</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() =>
            runSim('Fast-forwarded escalation to Secondary Responder (Vikram)!', () =>
              mobileApi.simFastForwardEscalation(serverUrl, token)
            )
          }
          disabled={busy}
          style={[styles.btn, styles.btnPurple]}
        >
          <Text style={styles.btnText}>2. Fast-Forward Escalation</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() =>
            runSim('Reset all SOS sessions & incidents.', () =>
              mobileApi.simReset(serverUrl, token)
            )
          }
          disabled={busy}
          style={[styles.btn, styles.btnDark]}
        >
          <Text style={styles.btnText}>3. Reset Demo State</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionHeader}>1-Tap Demo Account Switcher</Text>
        <Text style={styles.mutedText}>
          Switch accounts to verify PostgreSQL RLS scoping in real time.
        </Text>
        {demoAccounts.map((acc) => {
          const active = acc.id === currentUserId;
          return (
            <TouchableOpacity
              key={acc.id}
              onPress={() => onSwitchAccount(acc.email)}
              style={[styles.accRow, active && styles.accRowActive]}
            >
              <View>
                <Text style={styles.accName}>{acc.fullName}</Text>
                <Text style={styles.mutedText}>
                  {acc.email} • {acc.role.toUpperCase()}
                </Text>
              </View>
              {active && <Text style={styles.activeTag}>ACTIVE</Text>}
            </TouchableOpacity>
          );
        })}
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
  sectionHeader: { fontSize: 16, fontWeight: '800', color: '#f8fafc' },
  mutedText: { fontSize: 12, color: '#94a3b8' },
  btn: { borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
  btnRed: { backgroundColor: '#dc2626' },
  btnPurple: { backgroundColor: '#7c3aed' },
  btnDark: { backgroundColor: '#1e293b', borderWidth: 1, borderColor: '#334155' },
  btnText: { color: '#ffffff', fontWeight: '800', fontSize: 13 },
  accRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#020617',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
    padding: 12,
  },
  accRowActive: { borderColor: '#38bdf8', backgroundColor: '#082f49' },
  accName: { color: '#ffffff', fontWeight: '800', fontSize: 14 },
  activeTag: { color: '#38bdf8', fontWeight: '900', fontSize: 11 },
});
