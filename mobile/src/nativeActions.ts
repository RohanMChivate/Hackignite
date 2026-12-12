import { Alert, Linking, Platform } from 'react-native';
import * as Battery from 'expo-battery';
import * as Haptics from 'expo-haptics';
import * as Location from 'expo-location';
import * as SMS from 'expo-sms';

export async function callPhoneNumber(phone: string): Promise<void> {
  const cleaned = phone.replace(/[^\d+]/g, '');
  if (!cleaned) {
    Alert.alert('Missing Phone Number', 'No phone number configured for this contact.');
    return;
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
  const cleaned = recipients.map((r) => r.replace(/[^\d+]/g, '')).filter(Boolean);
  if (cleaned.length === 0) {
    Alert.alert('No SMS Recipients', 'Add a trusted contact phone number first.');
    return false;
  }

  const isAvailable = await SMS.isAvailableAsync();
  if (isAvailable) {
    await SMS.sendSMSAsync(cleaned, message);
    return true;
  }

  // Fallback to sms: URI scheme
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
