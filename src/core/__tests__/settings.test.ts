import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MAX_CUSTOM_VOICE_ENDPOINT_LENGTH,
  SETTINGS_STORAGE_KEY,
  SETTINGS_VERSION,
  loadSettings,
  migrateSettings,
  saveSettings,
  type StorageLike,
  type UserSettings,
} from '../settings';

afterEach(() => {
  vi.unstubAllGlobals();
});

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & {
  store: Record<string, string>;
} {
  const store: Record<string, string> = { ...initial };
  return {
    store,
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(store, key)
        ? store[key]
        : null;
    },
    setItem(key: string, value: string) {
      store[key] = value;
    },
  };
}

describe('DEFAULT_SETTINGS', () => {
  it('defines expected v1 default values and is frozen', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      version: 1,
      roundDurationSeconds: 180,
      voicePersona: 'default_male',
      voiceBackend: 'auto',
      customVoiceEndpoint: '',
      customVoiceProfileId: null,
      showPoseOverlay: true,
      recordRound: false,
      demoMode: false,
      voiceEnabled: true,
    });
    expect(SETTINGS_VERSION).toBe(1);
    expect(Object.isFrozen(DEFAULT_SETTINGS)).toBe(true);
  });
});

describe('migrateSettings', () => {
  it('returns fresh default copies for null, undefined, and non-object inputs', () => {
    const invalidInputs: unknown[] = [
      null,
      undefined,
      'settings',
      123,
      NaN,
      true,
      false,
      [],
      ['180'],
      new Date(),
      () => {},
    ];

    for (const input of invalidInputs) {
      const result = migrateSettings(input);
      expect(result).toEqual(DEFAULT_SETTINGS);
      expect(result).not.toBe(DEFAULT_SETTINGS);
    }
  });

  it('preserves valid v1 settings across all supported durations, personas, and voiceBackends', () => {
    const input: UserSettings = {
      version: 1,
      roundDurationSeconds: 120,
      voicePersona: 'old_school_cornerman',
      voiceBackend: 'custom',
      customVoiceEndpoint: '  https://voice.example.com/tts  ',
      customVoiceProfileId: null,
      showPoseOverlay: false,
      recordRound: true,
      demoMode: true,
      voiceEnabled: false,
    };

    expect(migrateSettings(input)).toEqual({
      version: 1,
      roundDurationSeconds: 120,
      voicePersona: 'old_school_cornerman',
      voiceBackend: 'custom',
      customVoiceEndpoint: 'https://voice.example.com/tts',
      customVoiceProfileId: null,
      showPoseOverlay: false,
      recordRound: true,
      demoMode: true,
      voiceEnabled: false,
    });

    // Supports custom integer round durations across 10..600 seconds
    for (const customSeconds of [10, 15, 45, 60, 90, 120, 180, 240, 600]) {
      expect(
        migrateSettings({ roundDurationSeconds: customSeconds })
          .roundDurationSeconds,
      ).toBe(customSeconds);
    }

    // Supports all 7 voice personas including drill_sergeant and zen_counterpuncher
    for (const persona of [
      'default_male',
      'default_female',
      'old_school_cornerman',
      'calm_technician',
      'drill_sergeant',
      'zen_counterpuncher',
      'custom',
    ] as const) {
      expect(migrateSettings({ voicePersona: persona }).voicePersona).toBe(
        persona,
      );
    }

    // Backwards-compatible v1 stored settings without voiceBackend default cleanly to 'auto'
    expect(
      migrateSettings({
        version: 1,
        roundDurationSeconds: 60,
        voicePersona: 'calm_technician',
        customVoiceEndpoint: '',
        showPoseOverlay: true,
        recordRound: false,
        demoMode: true,
        voiceEnabled: true,
      }).voiceBackend,
    ).toBe('auto');

    // Invalid voiceBackend values fall back cleanly to 'auto'
    for (const badBackend of ['elevenlabs', 'AUTO', '', 123, null, {}]) {
      expect(migrateSettings({ voiceBackend: badBackend }).voiceBackend).toBe(
        'auto',
      );
    }
  });

  it('migrates legacy v0 shapes (durationMinutes and persona) without throwing', () => {
    expect(
      migrateSettings({
        durationMinutes: 1,
        persona: 'calm_technician',
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      roundDurationSeconds: 60,
      voicePersona: 'calm_technician',
    });

    expect(
      migrateSettings({
        version: 0,
        durationMinutes: 2,
        persona: 'default_female',
        showPoseOverlay: false,
        voiceEnabled: false,
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      roundDurationSeconds: 120,
      voicePersona: 'default_female',
      showPoseOverlay: false,
      voiceEnabled: false,
    });

    expect(
      migrateSettings({
        version: 0,
        durationMinutes: 3,
        persona: 'custom',
        customVoiceEndpoint: '/api/voice',
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      roundDurationSeconds: 180,
      voicePersona: 'custom',
      customVoiceEndpoint: '/api/voice',
    });
  });

  it('prefers valid v1 fields over legacy v0 fields when both are present', () => {
    const result = migrateSettings({
      version: 1,
      roundDurationSeconds: 60,
      durationMinutes: 3,
      voicePersona: 'old_school_cornerman',
      persona: 'default_female',
    });

    expect(result.roundDurationSeconds).toBe(60);
    expect(result.voicePersona).toBe('old_school_cornerman');
  });

  it('rounds/clamps finite durations into 10..600 and falls back to defaults for non-finite durations, unknown personas, and corrupt fields', () => {
    expect(migrateSettings({ roundDurationSeconds: 0 }).roundDurationSeconds).toBe(10);
    expect(migrateSettings({ roundDurationSeconds: -60 }).roundDurationSeconds).toBe(10);
    expect(migrateSettings({ roundDurationSeconds: 9 }).roundDurationSeconds).toBe(10);
    expect(migrateSettings({ roundDurationSeconds: 44.6 }).roundDurationSeconds).toBe(45);
    expect(migrateSettings({ roundDurationSeconds: 180.5 }).roundDurationSeconds).toBe(181);
    expect(migrateSettings({ roundDurationSeconds: 601 }).roundDurationSeconds).toBe(600);
    expect(migrateSettings({ roundDurationSeconds: 999 }).roundDurationSeconds).toBe(600);

    const invalidNonNumericDurations: unknown[] = [
      NaN,
      Infinity,
      -Infinity,
      '180',
      null,
      {},
    ];

    for (const badDuration of invalidNonNumericDurations) {
      expect(
        migrateSettings({ roundDurationSeconds: badDuration }).roundDurationSeconds,
      ).toBe(DEFAULT_SETTINGS.roundDurationSeconds);
    }

    const badLegacyMinutes: unknown[] = [0, -1, 1.5, 4, NaN, Infinity, '2'];
    for (const badMin of badLegacyMinutes) {
      expect(
        migrateSettings({ durationMinutes: badMin }).roundDurationSeconds,
      ).toBe(DEFAULT_SETTINGS.roundDurationSeconds);
    }

    const badPersonas: unknown[] = [
      'unknown_coach',
      '',
      'DEFAULT_MALE',
      123,
      null,
      {},
    ];
    for (const badPersona of badPersonas) {
      expect(
        migrateSettings({ voicePersona: badPersona }).voicePersona,
      ).toBe(DEFAULT_SETTINGS.voicePersona);
    }

    expect(
      migrateSettings({
        version: 99,
        roundDurationSeconds: 120,
        showPoseOverlay: 'false',
        recordRound: 'true',
        demoMode: 1,
        voiceEnabled: 0,
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      roundDurationSeconds: 120,
    });
  });

  it('sanitizes customVoiceEndpoint and rejects dangerous URLs, bypasses, control chars, credentials, and oversized inputs', () => {
    expect(
      migrateSettings({ customVoiceEndpoint: 'https://api.example.com/speak' })
        .customVoiceEndpoint,
    ).toBe('https://api.example.com/speak');

    expect(
      migrateSettings({ customVoiceEndpoint: 'http://localhost:8787/tts' })
        .customVoiceEndpoint,
    ).toBe('http://localhost:8787/tts');

    expect(
      migrateSettings({ customVoiceEndpoint: '/api/tts?voice=1#fast' })
        .customVoiceEndpoint,
    ).toBe('/api/tts?voice=1#fast');

    const atLimitAbsolute =
      'https://example.com/' +
      'a'.repeat(MAX_CUSTOM_VOICE_ENDPOINT_LENGTH - 'https://example.com/'.length);
    expect(atLimitAbsolute.length).toBe(MAX_CUSTOM_VOICE_ENDPOINT_LENGTH);
    expect(
      migrateSettings({ customVoiceEndpoint: atLimitAbsolute })
        .customVoiceEndpoint,
    ).toBe(atLimitAbsolute);

    const atLimitRelative = '/' + 'a'.repeat(MAX_CUSTOM_VOICE_ENDPOINT_LENGTH - 1);
    expect(atLimitRelative.length).toBe(MAX_CUSTOM_VOICE_ENDPOINT_LENGTH);
    expect(
      migrateSettings({ customVoiceEndpoint: atLimitRelative })
        .customVoiceEndpoint,
    ).toBe(atLimitRelative);

    const unsafeOrInvalid: unknown[] = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'blob:https://example.com/123',
      '//evil.example.com/tts',
      '///evil.example.com/tts',
      '/..//evil.example.com/tts',
      '/.//evil.example.com/tts',
      '/a/../..//evil.example.com/tts',
      '/\\evil.example.com/tts',
      '/\t/evil.example.com/tts',
      '/\n/evil.example.com/tts',
      '/\r/evil.example.com/tts',
      '/api/tts\\evil',
      'https://example.com/tts\\evil',
      'https://example.com/\r\nX-Injected: 1',
      '/api/tts\u0000evil',
      '/api/tts\u007fevil',
      '\u0000https://example.com/tts',
      '\n/api/tts',
      'https://example.com/tts\n',
      'https://example.com/with space',
      '/api/with space',
      'https:evil.example.com/tts',
      'http:evil.example.com/tts',
      'https://user:pass@evil.example.com/tts',
      'https://user@evil.example.com/tts',
      'http://:pass@evil.example.com/tts',
      'https://example.com/' + 'a'.repeat(MAX_CUSTOM_VOICE_ENDPOINT_LENGTH),
      '/' + 'a'.repeat(MAX_CUSTOM_VOICE_ENDPOINT_LENGTH),
      'not a valid url',
      '   ',
      12345,
      null,
    ];

    for (const endpoint of unsafeOrInvalid) {
      expect(
        migrateSettings({ customVoiceEndpoint: endpoint }).customVoiceEndpoint,
      ).toBe('');
    }
  });

  it('resists prototype pollution payloads and hostile objects', () => {
    const jsonPayload = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},"prototype":{"polluted3":true},"roundDurationSeconds":120,"voicePersona":"calm_technician"}',
    ) as unknown;

    const migrated = migrateSettings(jsonPayload);

    expect(migrated.roundDurationSeconds).toBe(120);
    expect(migrated.voicePersona).toBe('calm_technician');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted3).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(migrated, '__proto__')).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(migrated, 'constructor')).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(migrated, 'prototype')).toBe(
      false,
    );

    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto.roundDurationSeconds = 60;
    nullProto.demoMode = true;
    expect(migrateSettings(nullProto)).toEqual({
      ...DEFAULT_SETTINGS,
      roundDurationSeconds: 60,
      demoMode: true,
    });

    const hostileGetter: Record<string, unknown> = {
      hasOwnProperty: () => {
        throw new Error('hijacked hasOwnProperty');
      },
      voicePersona: 'old_school_cornerman',
    };
    Object.defineProperty(hostileGetter, 'roundDurationSeconds', {
      enumerable: true,
      get() {
        throw new Error('getter explosion');
      },
    });

    expect(() => migrateSettings(hostileGetter)).not.toThrow();
    expect(migrateSettings(hostileGetter)).toEqual({
      ...DEFAULT_SETTINGS,
      voicePersona: 'old_school_cornerman',
    });

    const hostileProxy = new Proxy(
      { voicePersona: 'old_school_cornerman', roundDurationSeconds: 60 },
      {
        getOwnPropertyDescriptor(target, prop) {
          if (prop === 'roundDurationSeconds') {
            throw new Error('trap boom');
          }
          return Object.getOwnPropertyDescriptor(target, prop);
        },
      },
    );

    expect(() => migrateSettings(hostileProxy)).not.toThrow();
    expect(migrateSettings(hostileProxy)).toEqual({
      ...DEFAULT_SETTINGS,
      voicePersona: 'old_school_cornerman',
      roundDurationSeconds: DEFAULT_SETTINGS.roundDurationSeconds,
    });

    const hostileProtoProxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('proto trap boom');
        },
      },
    );
    expect(() => migrateSettings(hostileProtoProxy)).not.toThrow();
    expect(migrateSettings(hostileProtoProxy)).toEqual(DEFAULT_SETTINGS);
  });
});

describe('loadSettings & saveSettings', () => {
  it('round-trips valid settings through StorageLike', () => {
    const storage = createMemoryStorage();
    const toSave: UserSettings = {
      version: 1,
      roundDurationSeconds: 60,
      voicePersona: 'old_school_cornerman',
      voiceBackend: 'browser',
      customVoiceEndpoint: 'https://tts.example.com/v1',
      customVoiceProfileId: null,
      showPoseOverlay: false,
      recordRound: true,
      demoMode: true,
      voiceEnabled: false,
    };

    expect(saveSettings(toSave, storage)).toBe(true);
    expect(storage.store[SETTINGS_STORAGE_KEY]).toBeTypeOf('string');
    expect(loadSettings(storage)).toEqual(toSave);
  });

  it('migrates legacy v0 data stored in StorageLike on load', () => {
    const storage = createMemoryStorage({
      [SETTINGS_STORAGE_KEY]: JSON.stringify({
        version: 0,
        durationMinutes: 2,
        persona: 'calm_technician',
      }),
    });

    expect(loadSettings(storage)).toEqual({
      ...DEFAULT_SETTINGS,
      roundDurationSeconds: 120,
      voicePersona: 'calm_technician',
    });
  });

  it('sanitizes and clamps invalid fields before saving to storage', () => {
    const storage = createMemoryStorage();
    const dirty = {
      version: 1,
      roundDurationSeconds: 999,
      voicePersona: 'invalid',
      customVoiceEndpoint: 'javascript:alert(1)',
      showPoseOverlay: 'yes',
      recordRound: true,
      demoMode: false,
      voiceEnabled: true,
    } as unknown as UserSettings;

    expect(saveSettings(dirty, storage)).toBe(true);
    expect(loadSettings(storage)).toEqual({
      ...DEFAULT_SETTINGS,
      roundDurationSeconds: 600,
      recordRound: true,
    });

    const nonFiniteDirty = {
      ...dirty,
      roundDurationSeconds: NaN,
    } as unknown as UserSettings;
    expect(saveSettings(nonFiniteDirty, storage)).toBe(true);
    expect(loadSettings(storage)).toEqual({
      ...DEFAULT_SETTINGS,
      recordRound: true,
    });
  });

  it('returns defaults for missing or malformed JSON in storage', () => {
    const emptyStorage = createMemoryStorage();
    expect(loadSettings(emptyStorage)).toEqual(DEFAULT_SETTINGS);

    const corruptStorage = createMemoryStorage({
      [SETTINGS_STORAGE_KEY]: '{not valid json',
    });
    expect(loadSettings(corruptStorage)).toEqual(DEFAULT_SETTINGS);
  });

  it('never throws when storage operations throw or storage is unavailable', () => {
    const failingStorage: StorageLike = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };

    expect(loadSettings(failingStorage)).toEqual(DEFAULT_SETTINGS);
    expect(saveSettings({ ...DEFAULT_SETTINGS }, failingStorage)).toBe(false);
  });

  it('safely handles omitted storage when global localStorage is missing or throws on access', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    expect(saveSettings({ ...DEFAULT_SETTINGS })).toBe(false);

    const originalDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'localStorage',
    );
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('localStorage disabled');
      },
    });

    try {
      expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
      expect(saveSettings({ ...DEFAULT_SETTINGS })).toBe(false);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
      }
    }
  });

  it('defaults customVoiceProfileId to null and validates strictly against vp_<16 hex>', () => {
    expect(DEFAULT_SETTINGS.customVoiceProfileId).toBeNull();
    expect(migrateSettings({ roundDurationSeconds: 120 }).customVoiceProfileId).toBeNull();

    const validId = 'vp_0123456789abcdef';
    expect(
      migrateSettings({
        version: 1,
        customVoiceProfileId: validId,
      }).customVoiceProfileId,
    ).toBe(validId);

    for (const invalid of [
      null,
      undefined,
      '',
      'vp_short',
      'vp_0123456789ABCDEF',
      'vp_0123456789abcdef\n',
      '../etc/passwd',
      'vp_0123456789abcdefg',
      123,
      {},
    ]) {
      expect(
        migrateSettings({ customVoiceProfileId: invalid }).customVoiceProfileId,
      ).toBeNull();
    }
  });
});
