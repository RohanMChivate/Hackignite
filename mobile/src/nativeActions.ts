import { Alert, Linking, PermissionsAndroid, Platform } from 'react-native';
import * as Battery from 'expo-battery';
import * as Haptics from 'expo-haptics';
import * as Location from 'expo-location';
import * as SMS from 'expo-sms';
import {
  isSimEmergencyAvailable,
  placeDirectSimCall,
  sendSilentSimSmsBatch,
} from '../modules/sim-emergency';

export interface LocalSimDispatchLog {
  phone: string;
  channel: 'SIM_SMS' | 'SIM_CALL';
  status: 'SENT' | 'DIALING' | 'FALLBACK' | 'FAILED';
  detail: string;
}

const SEED_PLACEHOLDER_DIGITS = new Set([
  '919845011001',
  '919845011002',
  '919845022001',
  '919845022002',
  '919845022003',
  '919845033001',
]);

export function filterRealPhones(phones: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of phones) {
    const clean = raw.replace(/[^\d+]/g, '');
    const digits = clean.replace(/\D/g, '');
    if (!clean || SEED_PLACEHOLDER_DIGITS.has(digits)) continue;
    const normalized = clean.startsWith('+')
      ? clean
      : digits.length === 10
      ? `+91${digits}`
      : `+${digits}`;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

export async function checkAndRequestSimPermissions(): Promise<{
  nativeModuleAvailable: boolean;
  smsGranted: boolean;
  callGranted: boolean;
}> {
  const nativeModuleAvailable = isSimEmergencyAvailable();
  if (Platform.OS !== 'android') {
    return { nativeModuleAvailable, smsGranted: false, callGranted: false };
  }

  const res = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.SEND_SMS,
    PermissionsAndroid.PERMISSIONS.CALL_PHONE,
    PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE,
  ]);

  return {
    nativeModuleAvailable,
    smsGranted: res[PermissionsAndroid.PERMISSIONS.SEND_SMS] === PermissionsAndroid.RESULTS.GRANTED,
    callGranted: res[PermissionsAndroid.PERMISSIONS.CALL_PHONE] === PermissionsAndroid.RESULTS.GRANTED,
  };
}

export async function dispatchSilentSimEmergency(params: {
  phones: string[];
  smsMessage: string;
  placeCall: boolean;
}): Promise<LocalSimDispatchLog[]> {
  const targets = filterRealPhones(params.phones);
  if (targets.length === 0) {
    return [
      {
        phone: '--',
        channel: 'SIM_SMS',
        status: 'FAILED',
        detail: 'No real phone numbers configured (seed numbers skipped).',
      },
    ];
  }

  const logs: LocalSimDispatchLog[] = [];

  if (isSimEmergencyAvailable()) {
    const perms = await checkAndRequestSimPermissions();

    if (perms.smsGranted) {
      try {
        const smsRes = await sendSilentSimSmsBatch(targets, params.smsMessage);
        for (const r of smsRes) {
          logs.push({
            phone: r.phone,
            channel: 'SIM_SMS',
            status: r.status,
            detail: r.detail,
          });
        }
      } catch (e) {
        logs.push({
          phone: targets.join(', '),
          channel: 'SIM_SMS',
          status: 'FAILED',
          detail: (e as Error).message,
        });
      }
    } else {
      logs.push({
        phone: targets.join(', '),
        channel: 'SIM_SMS',
        status: 'FAILED',
        detail: 'SEND_SMS permission denied in Android settings.',
      });
    }

    if (params.placeCall) {
      if (perms.callGranted) {
        try {
          const cRes = await placeDirectSimCall(targets[0]);
          logs.push({
            phone: cRes.phone,
            channel: 'SIM_CALL',
            status: 'DIALING',
            detail: 'Direct SIM call placed via ACTION_CALL',
          });
        } catch (e) {
          logs.push({
            phone: targets[0],
            channel: 'SIM_CALL',
            status: 'FAILED',
            detail: (e as Error).message,
          });
        }
      } else {
        logs.push({
          phone: targets[0],
          channel: 'SIM_CALL',
          status: 'FAILED',
          detail: 'CALL_PHONE permission denied in Android settings.',
        });
      }
    }

    return logs;
  }

  // Fallback when running inside Expo Go (no custom Kotlin module compiled)
  logs.push({
    phone: targets.join(', '),
    channel: 'SIM_SMS',
    status: 'FALLBACK',
    detail: 'Running in Expo Go — install the built .apk for silent background SIM SMS & Call.',
  });
  return logs;
}

export async function callPhoneNumber(phone: string): Promise<void> {
  const cleaned = phone.replace(/[^\d+]/g, '');
  if (!cleaned) {
    Alert.alert('Missing Phone Number', 'No phone number configured for this contact.');
    return;
  }

  if (isSimEmergencyAvailable()) {
    const perms = await checkAndRequestSimPermissions();
    if (perms.callGranted) {
      await placeDirectSimCall(cleaned);
      return;
    }
  }

  const url = `tel:${cleaned}`;
  const supported = await Linking.canOpenURL(url);
  if (!supported) {
    Alert.alert('Dialer Unavailable', `Cannot open phone dialer for ${cleaned} on this device.`);
    return;
  }
  await Linking.openURL(url);
}

export async function sendNativeSms(recipients: string[], message: string): Promise<boolean> {
  const cleaned = filterRealPhones(recipients);
  if (cleaned.length === 0) {
    Alert.alert('No SMS Recipients', 'Add a real trusted contact phone number first.');
    return false;
  }

  if (isSimEmergencyAvailable()) {
    const perms = await checkAndRequestSimPermissions();
    if (perms.smsGranted) {
      await sendSilentSimSmsBatch(cleaned, message);
      return true;
    }
  }

  const isAvailable = await SMS.isAvailableAsync();
  if (isAvailable) {
    await SMS.sendSMSAsync(cleaned, message);
    return true;
  }

  const sep = Platform.OS === 'ios' ? '&' : '?';
  const smsUrl = `sms:${cleaned[0]}${sep}body=${encodeURIComponent(message)}`;
  const canOpen = await Linking.canOpenURL(smsUrl);
  if (canOpen) {
    await Linking.openURL(smsUrl);
    return true;
  }

  Alert.alert(
    'SMS Composer Unavailable',
    'SMS app is unavailable on this simulator/device. Copy payload:\n\n' + message
  );
  return false;
}

export async function readDeviceGps(): Promise<{
  lat: number;
  lng: number;
  speedMps: number;
  headingDeg: number;
} | null> {
  const { status } = await Location.requestForegroundPermissionsAsync();
  if (status !== 'granted') {
    return null;
  }
  const pos = await Location.getCurrentPositionAsync({
    accuracy: Location.Accuracy.High,
  });
  return {
    lat: Number(pos.coords.latitude.toFixed(6)),
    lng: Number(pos.coords.longitude.toFixed(6)),
    speedMps: Math.max(0, Number((pos.coords.speed ?? 0).toFixed(2))),
    headingDeg: Math.max(0, Math.round(pos.coords.heading ?? 0)),
  };
}

export async function readDeviceBatteryPct(): Promise<number> {
  try {
    const level = await Battery.getBatteryLevelAsync();
    if (level < 0 || level > 1) return 85;
    return Math.round(level * 100);
  } catch {
    return 85;
  }
}

export async function hapticWarning(): Promise<void> {
  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  } catch {
    // Ignore on devices without haptics
  }
}

export async function hapticHeavyTap(): Promise<void> {
  try {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
  } catch {
    // Ignore
  }
}
