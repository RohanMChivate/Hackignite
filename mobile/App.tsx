import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { createScopedSocket, detectDefaultServerUrl, mobileApi } from './src/api';
import { CitizenScreen } from './src/screens/CitizenScreen';
import { ContactsScreen } from './src/screens/ContactsScreen';
import { MapAlertsScreen } from './src/screens/MapAlertsScreen';
import { ProfileScreen } from './src/screens/ProfileScreen';
import {
  CitizenSosSession,
  DemoAccount,
  ExternalContact,
  IncidentClusterView,
  ResponderAlert,
  SafeJourney,
  TrustedContact,
  UserProfile,
} from './src/types';

type Tab = 'home' | 'map' | 'contacts' | 'profile';

export default function App() {
  const [serverUrl, setServerUrl] = useState<string>(detectDefaultServerUrl);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [trustedContacts, setTrustedContacts] = useState<TrustedContact[]>([]);
  const [externalContacts, setExternalContacts] = useState<ExternalContact[]>([]);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [session, setSession] = useState<CitizenSosSession | null>(null);
  const [journey, setJourney] = useState<SafeJourney | null>(null);
  const [alerts, setAlerts] = useState<ResponderAlert[]>([]);
  const [incidents, setIncidents] = useState<IncidentClusterView[]>([]);

  const [tab, setTab] = useState<Tab>('home');
  const [offlineSimulated, setOfflineSimulated] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

  const [email, setEmail] = useState('aarav@demo.pulse');
  const [password, setPassword] = useState('demo1234');
  const [loading, setLoading] = useState(false);

  const notifiedIncidentsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    void (async () => {
      const savedUrl = await AsyncStorage.getItem('pg_server_url');
      if (savedUrl) {
        setServerUrl(savedUrl);
      }
      const savedToken = await AsyncStorage.getItem('pg_token');
      if (savedToken) setToken(savedToken);
    })();
  }, []);

  const loadDemoAccounts = useCallback(async (url: string) => {
    try {
      const res = await mobileApi.getDemoAccounts(url);
      setDemoAccounts(res.accounts);
    } catch {
      // Backend unreachable on current URL
    }
  }, []);

  useEffect(() => {
    void loadDemoAccounts(serverUrl);
  }, [serverUrl, loadDemoAccounts]);

  const refreshAll = useCallback(async () => {
    if (!token) return;
    try {
      const [meRes, sosRes, jrnRes, alertRes, incRes] = await Promise.all([
        mobileApi.getMe(serverUrl, token),
        mobileApi.getMyActiveSos(serverUrl, token),
        mobileApi.getActiveJourney(serverUrl, token),
        mobileApi.getResponderAlerts(serverUrl, token),
        mobileApi.getIncidents(serverUrl, token),
      ]);
      setUser(meRes.user);
      setTrustedContacts(meRes.trustedContacts);
      setExternalContacts(meRes.externalContacts || []);
      setSession(sosRes.session);
      setJourney(jrnRes.journey);
      setAlerts(alertRes.alerts);
      setIncidents(incRes.incidents);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg.includes('401') || msg.toLowerCase().includes('token')) {
        await AsyncStorage.removeItem('pg_token');
        setToken(null);
        setUser(null);
      }
    }
  }, [serverUrl, token]);

  useEffect(() => {
    if (!token) return;
    void refreshAll();
    const timer = setInterval(() => {
      if (!offlineSimulated) {
        void refreshAll();
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [token, offlineSimulated, refreshAll]);

  useEffect(() => {
    if (!token || offlineSimulated) {
      setWsConnected(false);
      return;
    }
    const socket = createScopedSocket(serverUrl, token);
    socket.on('connect', () => setWsConnected(true));
    socket.on('disconnect', () => setWsConnected(false));

    socket.on('sos:activated', () => void refreshAll());
    socket.on('sos:escalated', () => void refreshAll());
    socket.on('sos:status_changed', () => void refreshAll());
    socket.on('sos:revoked', () => void refreshAll());
    socket.on('sos:updated', () => void refreshAll());
    socket.on('system:reset', () => void refreshAll());

    socket.on(
      'sos:alert_received',
      (payload: { incidentCode?: string; tier?: string }) => {
        Alert.alert(
          payload?.tier === 'secondary' ? 'ESCALATED SOS ALERT' : 'URGENT SOS ALERT',
          `An authorized contact needs help immediately.`
        );
        void refreshAll();
      }
    );

    socket.on(
      'responder:alert',
      (payload: { incidentId?: string; incidentCode?: string; escalated?: boolean }) => {
        if (payload?.incidentId && notifiedIncidentsRef.current.has(payload.incidentId)) {
          void refreshAll();
          return;
        }
        if (payload?.incidentId) {
          notifiedIncidentsRef.current.add(payload.incidentId);
        }
        Alert.alert(
          payload?.escalated ? 'ESCALATED SOS ALERT' : 'URGENT SOS ALERT',
          `Incident ${payload?.incidentCode || ''} requires immediate attention.`
        );
        void refreshAll();
      }
    );

    socket.on('telemetry:update', () => void refreshAll());
    socket.on('incident:updated', () => void refreshAll());
    socket.on('incidents:updated', () => void refreshAll());

    return () => {
      socket.disconnect();
    };
  }, [serverUrl, token, offlineSimulated, refreshAll]);

  async function handleLogin(targetEmail: string, targetPass: string) {
    setLoading(true);
    try {
      await AsyncStorage.setItem('pg_server_url', serverUrl);
      const res = await mobileApi.login(serverUrl, targetEmail, targetPass);
      await AsyncStorage.setItem('pg_token', res.token);
      notifiedIncidentsRef.current.clear();
      setToken(res.token);
      setUser(res.user);
      if (res.user.role === 'responder' || res.user.role === 'coordinator') {
        setTab('map');
      } else {
        setTab('home');
      }
    } catch (err) {
      Alert.alert(
        'Connection / Login Error',
        `${(err as Error).message}\n\nCheck Backend Server URL (${serverUrl}).`
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleLogout() {
    await AsyncStorage.removeItem('pg_token');
    notifiedIncidentsRef.current.clear();
    setToken(null);
    setUser(null);
    setSession(null);
    setAlerts([]);
    setIncidents([]);
  }

  async function handleUpdateServerUrl(url: string) {
    setServerUrl(url);
    await AsyncStorage.setItem('pg_server_url', url);
  }

  // Clean Light SOS Emergency Login Screen (matching reference branding)
  if (!token || !user) {
    return (
      <SafeAreaView style={styles.safe}>
        <StatusBar barStyle="dark-content" />
        <ScrollView contentContainerStyle={styles.loginContainer}>
          <View style={styles.logoHeader}>
            <View style={styles.logoShield}>
              <Ionicons name="shield-checkmark" size={30} color="#FFFFFF" />
            </View>
            <View>
              <Text style={styles.brandTitle}>SOS Emergency</Text>
              <Text style={styles.brandSub}>Be Safe. Get Help. Instantly.</Text>
            </View>
          </View>

          <View style={styles.card}>
            <Text style={styles.label}>Backend Server URL</Text>
            <TextInput
              value={serverUrl}
              onChangeText={setServerUrl}
              autoCapitalize="none"
              placeholder="http://10.184.206.66:4000"
              placeholderTextColor="#94A3B8"
              style={styles.input}
            />
            <TouchableOpacity
              onPress={() => void loadDemoAccounts(serverUrl)}
              style={styles.testConnBtn}
            >
              <Text style={styles.testConnText}>Test Server Connection</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.card}>
            <Text style={styles.label}>Email</Text>
            <TextInput
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              style={styles.input}
            />
            <Text style={styles.label}>Password</Text>
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              style={styles.input}
            />
            <TouchableOpacity
              onPress={() => void handleLogin(email, password)}
              disabled={loading}
              style={styles.loginBtn}
            >
              <Text style={styles.loginBtnText}>{loading ? 'Signing in...' : 'Sign In'}</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Quick Demo Accounts (Pass: demo1234)</Text>
            {demoAccounts.length === 0 ? (
              <Text style={styles.mutedText}>
                Tap "Test Server Connection" after verifying server URL.
              </Text>
            ) : (
              demoAccounts.map((acc) => (
                <TouchableOpacity
                  key={acc.id}
                  onPress={() => void handleLogin(acc.email, 'demo1234')}
                  style={styles.demoRow}
                >
                  <View>
                    <Text style={styles.demoName}>{acc.fullName}</Text>
                    <Text style={styles.mutedText}>{acc.email}</Text>
                  </View>
                  <Text style={styles.roleTag}>{acc.role.toUpperCase()}</Text>
                </TouchableOpacity>
              ))
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="dark-content" />

      {/* Main Content */}
      <View style={{ flex: 1 }}>
        {tab === 'home' && (
          <CitizenScreen
            serverUrl={serverUrl}
            token={token}
            user={user}
            trustedContacts={trustedContacts}
            externalContacts={externalContacts}
            session={session}
            journey={journey}
            alertCount={alerts.length}
            offlineSimulated={offlineSimulated}
            onToggleOffline={setOfflineSimulated}
            onOpenAlerts={() => setTab('map')}
            onOpenContacts={() => setTab('contacts')}
            onRefresh={refreshAll}
          />
        )}
        {tab === 'map' && (
          <MapAlertsScreen
            serverUrl={serverUrl}
            token={token}
            user={user}
            alerts={alerts}
            incidents={incidents}
            onRefresh={refreshAll}
          />
        )}
        {tab === 'contacts' && (
          <ContactsScreen
            serverUrl={serverUrl}
            token={token}
            user={user}
            trustedContacts={trustedContacts}
            externalContacts={externalContacts}
            onRefresh={refreshAll}
          />
        )}
        {tab === 'profile' && (
          <ProfileScreen
            serverUrl={serverUrl}
            onChangeServerUrl={(u) => void handleUpdateServerUrl(u)}
            token={token}
            user={user}
            demoAccounts={demoAccounts}
            onSwitchAccount={(e) => handleLogin(e, 'demo1234')}
            onRefresh={refreshAll}
            onLogout={handleLogout}
          />
        )}
      </View>

      {/* Clean White 4-Tab Bottom Navigation Bar (matches reference image) */}
      <View style={styles.tabBar}>
        <TouchableOpacity onPress={() => setTab('home')} style={styles.tabItem}>
          <Ionicons
            name={tab === 'home' ? 'home' : 'home-outline'}
            size={21}
            color={tab === 'home' ? '#EF4444' : '#94A3B8'}
          />
          <Text style={[styles.tabText, tab === 'home' && styles.tabTextActive]}>Home</Text>
        </TouchableOpacity>

        <TouchableOpacity onPress={() => setTab('map')} style={styles.tabItem}>
          <View>
            <Ionicons
              name={tab === 'map' ? 'map' : 'map-outline'}
              size={21}
              color={tab === 'map' ? '#EF4444' : '#94A3B8'}
            />
            {alerts.length > 0 && <View style={styles.tabBadgeDot} />}
          </View>
          <Text style={[styles.tabText, tab === 'map' && styles.tabTextActive]}>
            Map{alerts.length > 0 ? ` (${alerts.length})` : ''}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity onPress={() => setTab('contacts')} style={styles.tabItem}>
          <Ionicons
            name={tab === 'contacts' ? 'people' : 'people-outline'}
            size={21}
            color={tab === 'contacts' ? '#EF4444' : '#94A3B8'}
          />
          <Text style={[styles.tabText, tab === 'contacts' && styles.tabTextActive]}>Contacts</Text>
        </TouchableOpacity>

        <TouchableOpacity onPress={() => setTab('profile')} style={styles.tabItem}>
          <Ionicons
            name={tab === 'profile' ? 'person' : 'person-outline'}
            size={21}
            color={tab === 'profile' ? '#EF4444' : '#94A3B8'}
          />
          <Text style={[styles.tabText, tab === 'profile' && styles.tabTextActive]}>Profile</Text>
        </TouchableOpacity>
      </View>

      {!wsConnected && (
        <View style={styles.offlineStrip}>
          <Text style={styles.offlineStripText}>
            {offlineSimulated ? 'Offline SIM SMS Mode' : 'Connecting to realtime server...'}
          </Text>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 28) : 0,
  },
  loginContainer: { padding: 20, gap: 16, paddingBottom: 40 },
  logoHeader: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingTop: 10 },
  logoShield: {
    width: 56,
    height: 56,
    borderRadius: 16,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
  brandTitle: { color: '#0F172A', fontWeight: '900', fontSize: 24 },
  brandSub: { color: '#64748B', fontSize: 13, marginTop: 2 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  label: { color: '#334155', fontSize: 12, fontWeight: '700' },
  sectionTitle: { color: '#0F172A', fontSize: 14, fontWeight: '800' },
  mutedText: { color: '#64748B', fontSize: 12 },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#0F172A',
    fontSize: 14,
  },
  testConnBtn: {
    backgroundColor: '#FEF2F2',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  testConnText: { color: '#EF4444', fontWeight: '700', fontSize: 12 },
  loginBtn: {
    backgroundColor: '#EF4444',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  loginBtnText: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
  demoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  demoName: { color: '#0F172A', fontWeight: '800', fontSize: 14 },
  roleTag: {
    color: '#DC2626',
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    fontSize: 10,
    fontWeight: '800',
  },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    paddingBottom: Platform.OS === 'android' ? 16 : 8,
    paddingTop: 8,
  },
  tabItem: { flex: 1, alignItems: 'center', gap: 3 },
  tabText: { color: '#94A3B8', fontSize: 11, fontWeight: '700' },
  tabTextActive: { color: '#EF4444' },
  tabBadgeDot: {
    position: 'absolute',
    top: -1,
    right: -4,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#EF4444',
  },
  offlineStrip: {
    backgroundColor: '#FEF3C7',
    paddingVertical: 3,
    alignItems: 'center',
  },
  offlineStripText: { fontSize: 10, fontWeight: '700', color: '#92400E' },
});
