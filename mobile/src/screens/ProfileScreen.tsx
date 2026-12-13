import { useEffect, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { mobileApi } from '../api';
import { DemoAccount, MedicalProfile, UserProfile } from '../types';

interface ProfileScreenProps {
  serverUrl: string;
  onChangeServerUrl: (url: string) => void;
  token: string;
  user: UserProfile;
  demoAccounts: DemoAccount[];
  onSwitchAccount: (email: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onLogout: () => Promise<void>;
}

const DEFAULT_MEDICAL: MedicalProfile = {
  bloodGroup: 'B+',
  allergies: 'None',
  medicalConditions: 'None',
  emergencyContact: '+91 98765 43210',
  degreeSubtitle: 'PulseGuard Safety Member',
};

export function ProfileScreen({
  serverUrl,
  onChangeServerUrl,
  token,
  user,
  demoAccounts,
  onSwitchAccount,
  onRefresh,
  onLogout,
}: ProfileScreenProps) {
  const [med, setMed] = useState<MedicalProfile>(DEFAULT_MEDICAL);
  const [editingMed, setEditingMed] = useState(false);
  const [urlInput, setUrlInput] = useState(serverUrl);
  const [busySim, setBusySim] = useState(false);

  useEffect(() => {
    void (async () => {
      const saved = await AsyncStorage.getItem(`pg_med_${user.id}`);
      if (saved) {
        setMed(JSON.parse(saved) as MedicalProfile);
      }
    })();
  }, [user.id]);

  async function saveMedical() {
    await AsyncStorage.setItem(`pg_med_${user.id}`, JSON.stringify(med));
    setEditingMed(false);
  }

  async function runSim(label: string, fn: () => Promise<unknown>) {
    setBusySim(true);
    try {
      await fn();
      await onRefresh();
      Alert.alert('Simulator Updated', label);
    } catch (e) {
      Alert.alert('Simulator Error', (e as Error).message);
    } finally {
      setBusySim(false);
    }
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.pageTitle}>My Profile</Text>
        <TouchableOpacity onPress={() => setEditingMed((v) => !v)} style={styles.gearBtn}>
          <Ionicons name={editingMed ? 'checkmark' : 'create-outline'} size={20} color="#0F172A" />
        </TouchableOpacity>
      </View>

      {/* Profile Header Card */}
      <View style={styles.profileCard}>
        <View style={[styles.bigAvatar, { backgroundColor: user.avatarColor || '#EF4444' }]}>
          <Text style={styles.bigAvatarText}>{user.fullName.slice(0, 2).toUpperCase()}</Text>
        </View>
        <Text style={styles.userName}>{user.fullName}</Text>
        <Text style={styles.userSub}>
          {med.degreeSubtitle} • {user.role.toUpperCase()}
        </Text>
      </View>

      {/* Medical & Emergency Info Card (matches My Profile screen in reference image) */}
      <View style={styles.card}>
        {editingMed ? (
          <View style={{ gap: 10 }}>
            <Text style={styles.sectionTitle}>Edit Medical Info</Text>
            <TextInput
              value={med.bloodGroup}
              onChangeText={(v) => setMed((p) => ({ ...p, bloodGroup: v }))}
              placeholder="Blood Group"
              style={styles.input}
            />
            <TextInput
              value={med.allergies}
              onChangeText={(v) => setMed((p) => ({ ...p, allergies: v }))}
              placeholder="Allergies"
              style={styles.input}
            />
            <TextInput
              value={med.medicalConditions}
              onChangeText={(v) => setMed((p) => ({ ...p, medicalConditions: v }))}
              placeholder="Medical Conditions"
              style={styles.input}
            />
            <TextInput
              value={med.emergencyContact}
              onChangeText={(v) => setMed((p) => ({ ...p, emergencyContact: v }))}
              placeholder="Emergency Contact"
              style={styles.input}
            />
            <TouchableOpacity onPress={() => void saveMedical()} style={styles.redBtn}>
              <Text style={styles.redBtnText}>Save Medical Card</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <View style={styles.infoRow}>
              <View style={styles.infoLeft}>
                <Ionicons name="water" size={16} color="#EF4444" />
                <Text style={styles.infoLabel}>Blood Group</Text>
              </View>
              <Text style={styles.infoVal}>{med.bloodGroup}</Text>
            </View>
            <View style={styles.infoRow}>
              <View style={styles.infoLeft}>
                <Ionicons name="heart" size={16} color="#EF4444" />
                <Text style={styles.infoLabel}>Allergies</Text>
              </View>
              <Text style={styles.infoVal}>{med.allergies}</Text>
            </View>
            <View style={styles.infoRow}>
              <View style={styles.infoLeft}>
                <Ionicons name="medkit" size={16} color="#EF4444" />
                <Text style={styles.infoLabel}>Medical Conditions</Text>
              </View>
              <Text style={styles.infoVal}>{med.medicalConditions}</Text>
            </View>
            <View style={styles.infoRow}>
              <View style={styles.infoLeft}>
                <Ionicons name="call" size={16} color="#EF4444" />
                <Text style={styles.infoLabel}>Emergency Contact</Text>
              </View>
              <Text style={styles.infoVal}>{med.emergencyContact}</Text>
            </View>
          </>
        )}

        <View style={styles.shareNotice}>
          <Ionicons name="information-circle-outline" size={18} color="#EF4444" />
          <Text style={styles.shareNoticeText}>
            In case of emergency, this information will be shared with authorized responders.
          </Text>
        </View>
      </View>

      {/* Judge Simulator & Demo Account Switcher */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Judge Simulator & Account Switcher</Text>
        <View style={styles.rowGap}>
          <TouchableOpacity
            onPress={() =>
              void runSim('Spawned Aarav + Diya clustered SOS alerts!', () =>
                mobileApi.simSpawnCluster(serverUrl, token, 15)
              )
            }
            disabled={busySim}
            style={[styles.simBtn, { backgroundColor: '#EF4444' }]}
          >
            <Text style={styles.simBtnText}>Spawn Cluster</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() =>
              void runSim('Escalated active alerts to Secondary Responder!', () =>
                mobileApi.simFastForwardEscalation(serverUrl, token)
              )
            }
            disabled={busySim}
            style={[styles.simBtn, { backgroundColor: '#7C3AED' }]}
          >
            <Text style={styles.simBtnText}>Escalate Now</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() =>
              void runSim('Reset all SOS sessions & incidents.', () =>
                mobileApi.simReset(serverUrl, token)
              )
            }
            disabled={busySim}
            style={[styles.simBtn, { backgroundColor: '#475569' }]}
          >
            <Text style={styles.simBtnText}>Reset</Text>
          </TouchableOpacity>
        </View>

        {demoAccounts.map((acc) => {
          const active = acc.id === user.id;
          return (
            <TouchableOpacity
              key={acc.id}
              onPress={() => void onSwitchAccount(acc.email)}
              style={[styles.accRow, active && styles.accRowActive]}
            >
              <View>
                <Text style={styles.accName}>{acc.fullName}</Text>
                <Text style={styles.accSub}>
                  {acc.email} • {acc.role.toUpperCase()}
                </Text>
              </View>
              {active && <Text style={styles.activeTag}>ACTIVE</Text>}
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Server URL & Sign Out */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Backend Server URL</Text>
        <View style={styles.rowGap}>
          <TextInput
            value={urlInput}
            onChangeText={setUrlInput}
            autoCapitalize="none"
            style={[styles.input, { flex: 1 }]}
          />
          <TouchableOpacity
            onPress={() => {
              onChangeServerUrl(urlInput.trim());
              Alert.alert('Saved', `Server URL set to ${urlInput.trim()}`);
            }}
            style={styles.saveUrlBtn}
          >
            <Text style={styles.saveUrlText}>Apply</Text>
          </TouchableOpacity>
        </View>
        <TouchableOpacity onPress={() => void onLogout()} style={styles.logoutBtn}>
          <Text style={styles.logoutText}>Sign Out</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: '#F8FAFC' },
  container: { padding: 18, gap: 14, paddingBottom: 28 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  pageTitle: { fontSize: 20, fontWeight: '800', color: '#0F172A' },
  gearBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileCard: { alignItems: 'center', paddingVertical: 8, gap: 6 },
  bigAvatar: {
    width: 78,
    height: 78,
    borderRadius: 39,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bigAvatarText: { color: '#FFFFFF', fontSize: 26, fontWeight: '900' },
  userName: { fontSize: 19, fontWeight: '800', color: '#0F172A', marginTop: 4 },
  userSub: { fontSize: 12, color: '#64748B', fontWeight: '600' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 12,
  },
  sectionTitle: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  infoLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  infoLabel: { fontSize: 13, fontWeight: '600', color: '#334155' },
  infoVal: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  shareNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderRadius: 12,
    padding: 11,
  },
  shareNoticeText: { flex: 1, fontSize: 11, color: '#991B1B', fontWeight: '600' },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    color: '#0F172A',
  },
  redBtn: {
    backgroundColor: '#EF4444',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  redBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
  rowGap: { flexDirection: 'row', gap: 8 },
  simBtn: { flex: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  simBtnText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  accRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 11,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  accRowActive: { borderColor: '#EF4444', backgroundColor: '#FEF2F2' },
  accName: { fontSize: 13, fontWeight: '800', color: '#0F172A' },
  accSub: { fontSize: 11, color: '#64748B' },
  activeTag: { fontSize: 10, fontWeight: '900', color: '#EF4444' },
  saveUrlBtn: {
    backgroundColor: '#0F172A',
    borderRadius: 10,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  saveUrlText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
  logoutBtn: {
    borderWidth: 1,
    borderColor: '#EF4444',
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
  },
  logoutText: { color: '#EF4444', fontWeight: '800', fontSize: 13 },
});
