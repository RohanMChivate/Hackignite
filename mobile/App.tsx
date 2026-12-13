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
import { createScopedSocket, detectDefaultServerUrl, mobileApi } from './src/api';
import { CitizenScreen } from './src/screens/CitizenScreen';
import { IncidentsScreen } from './src/screens/IncidentsScreen';
import { ResponderScreen } from './src/screens/ResponderScreen';
import { SimScreen } from './src/screens/SimScreen';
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

type Tab = 'citizen' | 'responder' | 'incidents' | 'sim';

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

  const [tab, setTab] = useState<Tab>('citizen');
  const [offlineSimulated, setOfflineSimulated] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

  const [email, setEmail] = useState('aarav@demo.pulse');
  const [password, setPassword] = useState('demo1234');
  const [loading, setLoading] = useState(false);

  const notifiedIncidentsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    void (async () => {
      const savedUrl = await AsyncStorage.getItem('pg_server_url');
      if (
        savedUrl &&
        savedUrl !== 'http://192.168.1.34:4000' &&
        savedUrl !== 'http://192.168.1.40:4000' &&
        savedUrl !== 'https://light-sites-float.loca.lt' &&
        savedUrl !== 'https://84826b373fedee.app.lhr.life' &&
        savedUrl !== 'https://3a9bc0d72eb21b.app.lhr.life' &&
        savedUrl !== 'https://1e738f631cc4cb.app.lhr.life' &&
        savedUrl !== 'https://34d77152f4b01a.app.lhr.life' &&
        savedUrl !== 'https://9afe7679433dfe.app.lhr.life'
      ) {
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
      // Backend might be unreachable on current URL until edited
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

    socket.on('sos:updated', () => {
      void refreshAll();
    });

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
      if (res.user.role === 'responder') setTab('responder');
      else if (res.user.role === 'coordinator') setTab('incidents');
      else setTab('citizen');
    } catch (err) {
      Alert.alert(
        'Connection / Login Error',
        `${(err as Error).message}\n\nVerify your phone & PC are on the same Wi-Fi and Backend URL (${serverUrl}) is reachable.`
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

  if (!token || !user) {
    return (
      <SafeAreaView style={styles.safe}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.loginContainer}>
          <Text style={styles.brandTag}>HACKIGNITE PS04 • ANDROID APP</Text>
          <Text style={styles.brandTitle}>PulseGuard SOS</Text>
          <Text style={styles.brandSub}>
            Real GPS, Battery, Phone Dialer & Native SMS Fallback wired to PostgreSQL RLS.
          </Text>

          <View style={styles.card}>
            <Text style={styles.label}>Backend Server URL (PC Wi-Fi IP)</Text>
            <TextInput
              value={serverUrl}
              onChangeText={setServerUrl}
              autoCapitalize="none"
              placeholder="https://bumpy-results-raise.loca.lt"
              placeholderTextColor="#64748b"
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
              <Text style={styles.loginBtnText}>{loading ? 'Connecting...' : 'Sign In'}</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>1-Tap Demo Accounts (Pass: demo1234)</Text>
            {demoAccounts.length === 0 ? (
              <Text style={styles.mutedText}>
                Tap "Test Server Connection" above after ensuring Wi-Fi & port 4000 are open.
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
      <StatusBar barStyle="light-content" />

      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>PulseGuard • {user.fullName}</Text>
          <Text style={styles.headerSub}>
            {wsConnected && !offlineSimulated ? '● LIVE RLS STREAM' : '● OFFLINE / SMS MODE'} •{' '}
            {user.role.toUpperCase()}
          </Text>
        </View>
        <TouchableOpacity onPress={handleLogout} style={styles.logoutBtn}>
          <Text style={styles.logoutText}>Sign Out</Text>
        </TouchableOpacity>
      </View>

      {/* Active Screen */}
      <View style={{ flex: 1 }}>
        {tab === 'citizen' && (
          <CitizenScreen
            serverUrl={serverUrl}
            token={token}
            user={user}
            trustedContacts={trustedContacts}
            externalContacts={externalContacts}
            session={session}
            journey={journey}
            offlineSimulated={offlineSimulated}
            onToggleOffline={setOfflineSimulated}
            onRefresh={refreshAll}
          />
        )}
        {tab === 'responder' && (
          <ResponderScreen
            serverUrl={serverUrl}
            token={token}
            user={user}
            alerts={alerts}
            onRefresh={refreshAll}
          />
        )}
        {tab === 'incidents' && <IncidentsScreen incidents={incidents} />}
        {tab === 'sim' && (
          <SimScreen
            serverUrl={serverUrl}
            token={token}
            demoAccounts={demoAccounts}
            currentUserId={user.id}
            onSwitchAccount={(e) => handleLogin(e, 'demo1234')}
            onRefresh={refreshAll}
          />
        )}
      </View>

      {/* Bottom Tab Bar */}
      <View style={styles.tabBar}>
        <TouchableOpacity onPress={() => setTab('citizen')} style={styles.tabItem}>
          <Text style={[styles.tabText, tab === 'citizen' && styles.tabActiveRed]}>SOS</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setTab('responder')} style={styles.tabItem}>
          <Text style={[styles.tabText, tab === 'responder' && styles.tabActiveBlue]}>
            Alerts ({alerts.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setTab('incidents')} style={styles.tabItem}>
          <Text style={[styles.tabText, tab === 'incidents' && styles.tabActiveAmber]}>
            Clusters ({incidents.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setTab('sim')} style={styles.tabItem}>
          <Text style={[styles.tabText, tab === 'sim' && styles.tabActivePurple]}>Sim / User</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#020617',
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 28) : 0,
  },
  loginContainer: { padding: 18, gap: 14, paddingBottom: 40 },
  brandTag: { color: '#fca5a5', fontWeight: '800', fontSize: 11, letterSpacing: 1 },
  brandTitle: { color: '#ffffff', fontWeight: '900', fontSize: 28 },
  brandSub: { color: '#94a3b8', fontSize: 13 },
  card: {
    backgroundColor: '#0f172a',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#1e293b',
    gap: 10,
  },
  label: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  sectionTitle: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  mutedText: { color: '#94a3b8', fontSize: 12 },
  input: {
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#ffffff',
    fontSize: 14,
  },
  testConnBtn: {
    backgroundColor: '#1e293b',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  testConnText: { color: '#38bdf8', fontWeight: '700', fontSize: 12 },
  loginBtn: {
    backgroundColor: '#dc2626',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  loginBtnText: { color: '#ffffff', fontWeight: '900', fontSize: 14 },
  demoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#020617',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
  },
  demoName: { color: '#ffffff', fontWeight: '800', fontSize: 14 },
  roleTag: {
    color: '#e2e8f0',
    backgroundColor: '#1e293b',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    fontSize: 10,
    fontWeight: '800',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
    backgroundColor: '#090d16',
  },
  headerTitle: { color: '#ffffff', fontWeight: '900', fontSize: 15 },
  headerSub: { color: '#34d399', fontSize: 11, fontWeight: '700', marginTop: 2 },
  logoutBtn: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  logoutText: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
    backgroundColor: '#090d16',
  },
  tabItem: { flex: 1, paddingVertical: 14, alignItems: 'center' },
  tabText: { color: '#94a3b8', fontSize: 12, fontWeight: '800' },
  tabActiveRed: { color: '#f87171' },
  tabActiveBlue: { color: '#60a5fa' },
  tabActiveAmber: { color: '#fbbf24' },
  tabActivePurple: { color: '#c084fc' },
});
