import { useState } from 'react';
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
import { Ionicons } from '@expo/vector-icons';
import { mobileApi } from '../api';
import { callPhoneNumber, sendNativeSms } from '../nativeActions';
import { ExternalContact, TrustedContact, UserProfile } from '../types';

interface ContactsScreenProps {
  serverUrl: string;
  token: string;
  user: UserProfile;
  trustedContacts: TrustedContact[];
  externalContacts: ExternalContact[];
  onRefresh: () => Promise<void>;
}

export function ContactsScreen({
  serverUrl,
  token,
  user,
  trustedContacts,
  externalContacts,
  onRefresh,
}: ContactsScreenProps) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [isPrimary, setIsPrimary] = useState(true);
  const [saving, setSaving] = useState(false);

  const smsPreview = `SOS! ${user.fullName} needs help. Check live PulseGuard alerts.`;

  async function handleAddContact() {
    if (!name.trim() || !phone.trim()) {
      Alert.alert('Missing Details', 'Enter both contact name and phone number.');
      return;
    }
    setSaving(true);
    try {
      await mobileApi.saveExternalContact(serverUrl, token, {
        fullName: name.trim(),
        phone: phone.trim(),
        tier: isPrimary ? 'primary' : 'secondary',
        relationship: isPrimary ? 'Primary Emergency Contact' : 'Secondary Contact',
      });
      setName('');
      setPhone('');
      await onRefresh();
    } catch (e) {
      Alert.alert('Save Error', (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteExternal(id: string) {
    try {
      await mobileApi.deleteExternalContact(serverUrl, token, id);
      await onRefresh();
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    }
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.pageTitle}>Emergency Contacts</Text>
        <View style={styles.countBadge}>
          <Text style={styles.countText}>
            {externalContacts.length + trustedContacts.length} saved
          </Text>
        </View>
      </View>

      {/* External Real Phone Contacts */}
      {externalContacts.map((c) => (
        <View key={c.id} style={styles.contactCard}>
          <View style={styles.avatarCircle}>
            <Text style={styles.avatarInitials}>{c.fullName.slice(0, 2).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <View style={styles.nameRow}>
              <Text style={styles.contactName}>{c.fullName}</Text>
              <View style={[styles.tierPill, c.tier === 'primary' ? styles.primaryPill : styles.secPill]}>
                <Text
                  style={[
                    styles.tierText,
                    c.tier === 'primary' ? styles.primaryText : styles.secText,
                  ]}
                >
                  {c.tier.toUpperCase()}
                </Text>
              </View>
            </View>
            <Text style={styles.contactPhone}>{c.phone}</Text>
          </View>
          <View style={styles.actionIcons}>
            <TouchableOpacity onPress={() => void callPhoneNumber(c.phone)} style={styles.circleAction}>
              <Ionicons name="call-outline" size={18} color="#0F172A" />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => void sendNativeSms([c.phone], smsPreview)}
              style={styles.circleAction}
            >
              <Ionicons name="mail-outline" size={18} color="#0F172A" />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => void handleDeleteExternal(c.id)} style={styles.delAction}>
              <Ionicons name="trash-outline" size={16} color="#EF4444" />
            </TouchableOpacity>
          </View>
        </View>
      ))}

      {/* In-App Trusted Responders */}
      {trustedContacts.map((c) => (
        <View key={c.id} style={styles.contactCard}>
          <View style={[styles.avatarCircle, { backgroundColor: c.avatarColor || '#3B82F6' }]}>
            <Text style={[styles.avatarInitials, { color: '#FFFFFF' }]}>
              {c.fullName.slice(0, 2).toUpperCase()}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            <View style={styles.nameRow}>
              <Text style={styles.contactName}>{c.fullName}</Text>
              <View style={[styles.tierPill, c.tier === 'primary' ? styles.primaryPill : styles.secPill]}>
                <Text
                  style={[
                    styles.tierText,
                    c.tier === 'primary' ? styles.primaryText : styles.secText,
                  ]}
                >
                  {c.tier.toUpperCase()}
                </Text>
              </View>
            </View>
            <Text style={styles.contactPhone}>{c.phone} • In-App</Text>
          </View>
          <View style={styles.actionIcons}>
            <TouchableOpacity onPress={() => void callPhoneNumber(c.phone)} style={styles.circleAction}>
              <Ionicons name="call-outline" size={18} color="#0F172A" />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => void sendNativeSms([c.phone], smsPreview)}
              style={styles.circleAction}
            >
              <Ionicons name="mail-outline" size={18} color="#0F172A" />
            </TouchableOpacity>
          </View>
        </View>
      ))}

      {/* Add New Contact Card (matches bottom-left reference phone) */}
      <View style={styles.addCard}>
        <View style={styles.addHeader}>
          <View style={styles.plusCircle}>
            <Ionicons name="add" size={20} color="#2563EB" />
          </View>
          <View>
            <Text style={styles.addTitle}>Add New Contact</Text>
            <Text style={styles.addSub}>Receives instant SIM SMS & direct Call on SOS</Text>
          </View>
        </View>

        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Contact Name (e.g. Mom, Atharv)"
          placeholderTextColor="#94A3B8"
          style={styles.input}
        />
        <TextInput
          value={phone}
          onChangeText={setPhone}
          placeholder="Phone (+9198XXXXXXXX)"
          placeholderTextColor="#94A3B8"
          keyboardType="phone-pad"
          style={styles.input}
        />

        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>Set as Primary Contact</Text>
          <Switch
            value={isPrimary}
            onValueChange={setIsPrimary}
            trackColor={{ false: '#E2E8F0', true: '#FCA5A5' }}
            thumbColor={isPrimary ? '#EF4444' : '#FFFFFF'}
          />
        </View>

        <TouchableOpacity
          onPress={handleAddContact}
          disabled={saving}
          style={styles.saveBtn}
        >
          <Text style={styles.saveBtnText}>{saving ? 'Saving...' : 'Save Emergency Contact'}</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: '#F8FAFC' },
  container: { padding: 18, gap: 12, paddingBottom: 28 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  pageTitle: { fontSize: 20, fontWeight: '800', color: '#0F172A' },
  countBadge: {
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  countText: { fontSize: 12, fontWeight: '700', color: '#DC2626' },
  contactCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 13,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 11,
  },
  avatarCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitials: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  contactName: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  contactPhone: { fontSize: 12, color: '#64748B', marginTop: 2 },
  tierPill: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  primaryPill: { backgroundColor: '#FEE2E2' },
  secPill: { backgroundColor: '#F3E8FF' },
  tierText: { fontSize: 9, fontWeight: '800' },
  primaryText: { color: '#DC2626' },
  secText: { color: '#7E22CE' },
  actionIcons: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  circleAction: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  delAction: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#FEF2F2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  addCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 11,
    marginTop: 4,
  },
  addHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  plusCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  addTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' },
  addSub: { fontSize: 11, color: '#64748B' },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 11,
    fontSize: 13,
    color: '#0F172A',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  switchLabel: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  saveBtn: {
    backgroundColor: '#EF4444',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  saveBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
});
