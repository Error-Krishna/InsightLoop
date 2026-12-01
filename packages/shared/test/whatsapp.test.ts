import { describe, expect, it } from 'vitest';
import {
  normalizePhoneNumber,
  WhatsAppConnectSchema,
  WhatsAppTestSendSchema,
  WHATSAPP_CONNECTION_STATES,
} from '../src/index.js';

describe('Shared WhatsApp Contracts & Phone Normalization', () => {
  it('normalizes Indian and international phone numbers consistently', () => {
    expect(normalizePhoneNumber('9876543210')).toBe('919876543210');
    expect(normalizePhoneNumber('+91 98765-43210')).toBe('919876543210');
    expect(normalizePhoneNumber('09876543210')).toBe('919876543210');
    expect(normalizePhoneNumber('919876543210')).toBe('919876543210');
    expect(normalizePhoneNumber('+1 415 555 0199')).toBe('14155550199');
    expect(normalizePhoneNumber('')).toBe('');
    expect(normalizePhoneNumber(null)).toBe('');
  });

  it('validates WhatsAppConnectSchema with required connection metadata', () => {
    const valid = WhatsAppConnectSchema.parse({
      waba_id: '100200300400',
      phone_number_id: '500600700800',
      display_number: '+91 98765 43210',
      access_token: 'EAAB_valid_test_token_123456',
    });
    expect(valid.provider).toBe('meta');
    expect(valid.onboarding_mode).toBe('manual_pilot');
    expect(valid.permissions).toEqual([]);

    expect(() =>
      WhatsAppConnectSchema.parse({
        waba_id: '',
        phone_number_id: '123',
        display_number: '9876543210',
        access_token: 'short',
      })
    ).toThrow();
  });

  it('validates WhatsAppTestSendSchema and exposes connection states', () => {
    const testSend = WhatsAppTestSendSchema.parse({
      to_phone: '9876543210',
      mode: 'text',
      text: 'Hello from Meta test number',
    });
    expect(testSend.language_code).toBe('en_US');
    expect(WHATSAPP_CONNECTION_STATES).toContain('CONNECTED');
    expect(WHATSAPP_CONNECTION_STATES).toContain('REAUTH_REQUIRED');
  });
});
