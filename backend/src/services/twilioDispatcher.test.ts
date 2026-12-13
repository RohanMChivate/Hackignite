import { describe, expect, it, vi } from 'vitest';
import {
  buildVoiceTwimlUrl,
  dispatchSimultaneousAlerts,
  normalizeE164Phone,
} from './twilioDispatcher.js';

describe('Twilio Simultaneous Call & SMS Dispatcher', () => {
  it('normalizes 10-digit and formatted phone numbers to E.164', () => {
    expect(normalizeE164Phone('9876543210')).toBe('+919876543210');
    expect(normalizeE164Phone('+91 98765-43210')).toBe('+919876543210');
    expect(normalizeE164Phone('+1 (737) 250-8034')).toBe('+17372508034');
  });

  it('skips synthetic seed placeholder numbers safely', async () => {
    const fetchMock = vi.fn();
    const res = await dispatchSimultaneousAlerts({
      targets: [
        { fullName: 'Seed Priya', phone: '+91-98450-22001', tier: 'primary' },
      ],
      smsBody: 'SOS Test',
      twimlUrl: buildVoiceTwimlUrl({ userName: 'Aarav', batteryPct: 80, escalated: false }),
      twilio: {
        enabled: true,
        accountSid: 'AC_TEST',
        authToken: 'TOKEN_TEST',
        fromNumber: '+17372508034',
      },
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res).toHaveLength(2);
    expect(res.every((r) => r.status === 'SKIPPED')).toBe(true);
  });

  it('fires SMS and Voice Calls simultaneously to all unique real primary numbers', async () => {
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      status: 201,
      json: async () => ({
        sid: url.includes('Messages.json') ? 'SM_MOCK_1' : 'CA_MOCK_1',
      }),
    }));

    const res = await dispatchSimultaneousAlerts({
      targets: [
        { fullName: 'Contact 1', phone: '+919876543210', tier: 'primary' },
        { fullName: 'Contact 1 Dup', phone: '9876543210', tier: 'primary' },
        { fullName: 'Contact 2', phone: '+919123456789', tier: 'primary' },
      ],
      smsBody: 'SOS Test',
      twimlUrl: buildVoiceTwimlUrl({ userName: 'Aarav', batteryPct: 80, escalated: false }),
      twilio: {
        enabled: true,
        accountSid: 'AC_TEST',
        authToken: 'TOKEN_TEST',
        fromNumber: '+17372508034',
      },
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    // 2 unique targets x 2 channels (SMS + CALL) = 4 simultaneous requests
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(res).toHaveLength(4);
    expect(res.filter((r) => r.channel === 'SMS' && r.status === 'SENT')).toHaveLength(2);
    expect(res.filter((r) => r.channel === 'CALL' && r.status === 'SENT')).toHaveLength(2);
  });
});
