import { requireOptionalNativeModule } from 'expo-modules-core';

export interface SimSmsResult {
  phone: string;
  status: 'SENT' | 'FAILED';
  detail: string;
}

interface SimEmergencyNativeInterface {
  isNativeAvailable(): boolean;
  sendSilentSmsBatch(recipients: string[], message: string): Promise<SimSmsResult[]>;
  placeDirectCall(phone: string): Promise<{ phone: string; status: string }>;
}

const NativeSimEmergency =
  requireOptionalNativeModule<SimEmergencyNativeInterface>('SimEmergency');

export function isSimEmergencyAvailable(): boolean {
  return Boolean(NativeSimEmergency?.isNativeAvailable?.());
}

export async function sendSilentSimSmsBatch(
  recipients: string[],
  message: string
): Promise<SimSmsResult[]> {
  if (!NativeSimEmergency) {
    throw new Error('Native SimEmergency module requires the built Android APK (not Expo Go).');
  }
  return NativeSimEmergency.sendSilentSmsBatch(recipients, message);
}

export async function placeDirectSimCall(
  phone: string
): Promise<{ phone: string; status: string }> {
  if (!NativeSimEmergency) {
    throw new Error('Native SimEmergency module requires the built Android APK (not Expo Go).');
  }
  return NativeSimEmergency.placeDirectCall(phone);
}
