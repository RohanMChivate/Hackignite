export interface AlertPhoneTarget {
  fullName: string;
  phone: string;
  tier: 'primary' | 'secondary';
}

export interface TwilioConfig {
  enabled: boolean;
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

export interface DispatchAttemptResult {
  targetName: string;
  phone: string;
  tier: 'primary' | 'secondary';
  channel: 'SMS' | 'CALL';
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  providerSid: string | null;
  detail: string;
}

const SEED_PLACEHOLDER_PHONES = new Set([
  '+919845011001',
  '+919845011002',
  '+919845022001',
  '+919845022002',
  '+919845022003',
  '+919845033001',
]);

/** Normalizes phone strings to E.164 format (defaults 10-digit local numbers to +91). */
export function normalizeE164Phone(raw: string): string {
  const stripped = raw.replace(/[^\d+]/g, '');
  if (!stripped) return '';
  if (stripped.startsWith('+')) return stripped;
  if (stripped.length === 10) return `+91${stripped}`;
  return `+${stripped}`;
}

export function buildVoiceTwimlUrl(params: {
  userName: string;
  batteryPct: number;
  escalated: boolean;
}): string {
  const prefix = params.escalated
    ? 'Escalated emergency SOS alert'
    : 'Urgent emergency SOS alert';
  const message = `${prefix} from ${params.userName} via PulseGuard. Device battery is ${params.batteryPct} percent. Please check your SMS or PulseGuard app immediately for live GPS tracking.`;
  return `https://twimlets.com/message?Message%5B0%5D=${encodeURIComponent(message)}`;
}

async function fetchWithRetry(
  doFetch: typeof fetch,
  url: string,
  init: RequestInit,
  retries = 1
): Promise<Response> {
  try {
    return await doFetch(url, init);
  } catch (err) {
    if (retries > 0) {
      await new Promise((r) => setTimeout(r, 350));
      return fetchWithRetry(doFetch, url, init, retries - 1);
    }
    throw err;
  }
}

/**
 * Fires Twilio SMS and Voice Call requests simultaneously across all authorized
 * phone targets in the given tier using Promise.allSettled.
 */
export async function dispatchSimultaneousAlerts(params: {
  targets: AlertPhoneTarget[];
  smsBody: string;
  twimlUrl: string;
  twilio: TwilioConfig;
  fetchFn?: typeof fetch;
}): Promise<DispatchAttemptResult[]> {
  const { targets, smsBody, twimlUrl, twilio } = params;
  const doFetch = params.fetchFn ?? fetch;

  // Deduplicate by normalized E.164 phone
  const uniqueTargets = new Map<string, AlertPhoneTarget & { normalizedPhone: string }>();
  for (const t of targets) {
    const norm = normalizeE164Phone(t.phone);
    if (norm && !uniqueTargets.has(norm)) {
      uniqueTargets.set(norm, { ...t, normalizedPhone: norm });
    }
  }

  const results: DispatchAttemptResult[] = [];
  const tasks: Array<Promise<DispatchAttemptResult>> = [];

  const authHeader =
    twilio.accountSid && twilio.authToken
      ? `Basic ${Buffer.from(`${twilio.accountSid}:${twilio.authToken}`).toString('base64')}`
      : '';
  const baseUrl = `https://api.twilio.com/2010-04-01/Accounts/${twilio.accountSid}`;

  for (const target of uniqueTargets.values()) {
    if (SEED_PLACEHOLDER_PHONES.has(target.normalizedPhone)) {
      for (const channel of ['SMS', 'CALL'] as const) {
        results.push({
          targetName: target.fullName,
          phone: target.normalizedPhone,
          tier: target.tier,
          channel,
          status: 'SKIPPED',
          providerSid: null,
          detail: 'Seed placeholder phone skipped; add a real verified phone number to dial/SMS.',
        });
      }
      continue;
    }

    if (!twilio.enabled || !twilio.accountSid || !twilio.authToken || !twilio.fromNumber) {
      for (const channel of ['SMS', 'CALL'] as const) {
        results.push({
          targetName: target.fullName,
          phone: target.normalizedPhone,
          tier: target.tier,
          channel,
          status: 'SKIPPED',
          providerSid: null,
          detail: 'Twilio not enabled or credentials missing in .env.',
        });
      }
      continue;
    }

    // 1. Simultaneous SMS request
    tasks.push(
      (async (): Promise<DispatchAttemptResult> => {
        try {
          const body = new URLSearchParams({
            To: target.normalizedPhone,
            From: twilio.fromNumber,
            Body: smsBody,
          });
          const res = await fetchWithRetry(doFetch, `${baseUrl}/Messages.json`, {
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
          });
          const data = (await res.json().catch(() => ({}))) as {
            sid?: string;
            message?: string;
            code?: number;
          };
          if (!res.ok) {
            return {
              targetName: target.fullName,
              phone: target.normalizedPhone,
              tier: target.tier,
              channel: 'SMS',
              status: 'FAILED',
              providerSid: null,
              detail: data.message || `Twilio SMS HTTP ${res.status}`,
            };
          }
          return {
            targetName: target.fullName,
            phone: target.normalizedPhone,
            tier: target.tier,
            channel: 'SMS',
            status: 'SENT',
            providerSid: data.sid || null,
            detail: 'SMS queued via Twilio',
          };
        } catch (err) {
          return {
            targetName: target.fullName,
            phone: target.normalizedPhone,
            tier: target.tier,
            channel: 'SMS',
            status: 'FAILED',
            providerSid: null,
            detail: (err as Error).message,
          };
        }
      })()
    );

    // 2. Simultaneous Voice Call request (uses Twimlet URL so Twilio Trial accounts work)
    tasks.push(
      (async (): Promise<DispatchAttemptResult> => {
        try {
          const body = new URLSearchParams({
            To: target.normalizedPhone,
            From: twilio.fromNumber,
            Url: twimlUrl,
            Method: 'GET',
          });
          const res = await fetchWithRetry(doFetch, `${baseUrl}/Calls.json`, {
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
          });
          const data = (await res.json().catch(() => ({}))) as {
            sid?: string;
            message?: string;
            code?: number;
          };
          if (!res.ok) {
            return {
              targetName: target.fullName,
              phone: target.normalizedPhone,
              tier: target.tier,
              channel: 'CALL',
              status: 'FAILED',
              providerSid: null,
              detail: data.message || `Twilio Call HTTP ${res.status}`,
            };
          }
          return {
            targetName: target.fullName,
            phone: target.normalizedPhone,
            tier: target.tier,
            channel: 'CALL',
            status: 'SENT',
            providerSid: data.sid || null,
            detail: 'Voice call initiated via Twilio',
          };
        } catch (err) {
          return {
            targetName: target.fullName,
            phone: target.normalizedPhone,
            tier: target.tier,
            channel: 'CALL',
            status: 'FAILED',
            providerSid: null,
            detail: (err as Error).message,
          };
        }
      })()
    );
  }

  const settled = await Promise.all(tasks);
  return [...results, ...settled];
}
