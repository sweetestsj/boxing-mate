import { afterEach, describe, expect, it, vi } from 'vitest';
import { VOICE_PERSONA_IDS, type CoachingCue, type FetchLike } from '../types';
import {
  HttpTtsVoiceAdapter,
  NoopVoiceAdapter,
  VOICE_PERSONAS,
  VOICE_PERSONA_LIST,
  formatCueForPersona,
  getPrimaryPersonaCuePhrases,
} from '../voice';

afterEach(() => {
  vi.useRealTimers();
});

describe('VOICE_PERSONAS & formatCueForPersona', () => {
  it('defines frozen presets with ttsInstructions and elevenLabsSettings for all 7 VoicePersonaIds', () => {
    expect(VOICE_PERSONA_LIST).toHaveLength(VOICE_PERSONA_IDS.length);
    expect(VOICE_PERSONA_LIST).toHaveLength(7);
    const names = new Set<string>();
    for (const id of VOICE_PERSONA_IDS) {
      const def = VOICE_PERSONAS[id];
      expect(def.id).toBe(id);
      expect(def.name.length).toBeGreaterThan(0);
      names.add(def.name);
      expect(def.description.length).toBeGreaterThan(0);
      expect(def.pitch).toBeGreaterThan(0);
      expect(def.rate).toBeGreaterThan(0);
      expect(def.ttsInstructions.trim().length).toBeGreaterThan(10);
      expect(def.elevenLabsSettings.stability).toBeGreaterThan(0);
      expect(def.elevenLabsSettings.stability).toBeLessThanOrEqual(1);
      expect(def.elevenLabsSettings.similarityBoost).toBeGreaterThan(0);
      expect(def.elevenLabsSettings.similarityBoost).toBeLessThanOrEqual(1);
      expect(def.elevenLabsSettings.style).toBeGreaterThanOrEqual(0);
      expect(def.elevenLabsSettings.style).toBeLessThanOrEqual(1);
      expect(typeof def.elevenLabsSettings.useSpeakerBoost).toBe('boolean');
      expect(Object.isFrozen(def)).toBe(true);
      expect(Object.isFrozen(def.elevenLabsSettings)).toBe(true);
    }
    expect(names.size).toBe(7);
    expect(VOICE_PERSONAS.default_male.name).toBe('Championship Hype');
    expect(VOICE_PERSONAS.default_female.name).toBe('Iron Viper');
    expect(VOICE_PERSONAS.old_school_cornerman.name).toBe('Philly Cornerman');
    expect(VOICE_PERSONAS.calm_technician.name).toBe('Ring Professor');
    expect(VOICE_PERSONAS.drill_sergeant.name).toBe('No-Mercy Drill');
    expect(VOICE_PERSONAS.zen_counterpuncher.name).toBe('Flow Counterpuncher');
    expect(Object.isFrozen(VOICE_PERSONAS)).toBe(true);
    expect(Object.isFrozen(VOICE_PERSONA_LIST)).toBe(true);
  });

  it('formats cues distinctly across all 7 personas and falls back to cue.text when unmapped', () => {
    const guardCue: CoachingCue = {
      id: 'g-1',
      category: 'guard',
      priority: 'high',
      text: 'Default guard cue',
      timestampMs: 1000,
      issueKey: 'left_guard_drop',
    };

    const oldSchool = formatCueForPersona(guardCue, 'old_school_cornerman');
    const technician = formatCueForPersona(guardCue, 'calm_technician');
    const female = formatCueForPersona(guardCue, 'default_female');
    const drill = formatCueForPersona(guardCue, 'drill_sergeant');
    const zen = formatCueForPersona(guardCue, 'zen_counterpuncher');

    expect(oldSchool).not.toBe(technician);
    expect(technician).not.toBe(female);
    expect(drill).not.toBe(zen);
    expect(oldSchool.toLowerCase()).toContain('kid');
    expect(technician.toLowerCase()).toContain('cheekbone');

    const renderedAll = new Set(
      VOICE_PERSONA_IDS.map((id) => formatCueForPersona(guardCue, id)),
    );
    expect(renderedAll.size).toBe(VOICE_PERSONA_IDS.length);

    const unmappedCue: CoachingCue = {
      id: 'u-1',
      category: 'positive',
      priority: 'low',
      text: 'Custom ring message',
      timestampMs: 2000,
      issueKey: 'unmapped_key',
    };
    expect(formatCueForPersona(unmappedCue, 'old_school_cornerman')).toBe(
      'Custom ring message',
    );

    for (const issueKey of [
      'left_guard_drop',
      'right_guard_drop',
      'left_guard_drop_punching',
      'right_guard_drop_punching',
      'guard_drop_punching',
      'left_heavy',
      'right_heavy',
      'combo_flurry',
      'single_shots',
      'post_combo_head',
      'static_head',
      'crossed_feet',
      'flat_footed',
      'inactivity_lull',
      'good_rhythm',
      'warning_30s',
      'warning_10s',
    ]) {
      for (const suffix of ['1', '2', '3']) {
        const cue: CoachingCue = {
          id: `${issueKey}-${suffix}`,
          category:
            issueKey === 'crossed_feet' || issueKey === 'flat_footed'
              ? 'footwork'
              : issueKey === 'warning_30s' || issueKey === 'warning_10s'
                ? 'pacing'
                : 'guard',
          priority: 'high',
          text: 'Fallback text',
          timestampMs: 3000,
          issueKey,
        };
        const variants = new Set(
          VOICE_PERSONA_IDS.map((id) => formatCueForPersona(cue, id)),
        );
        expect(variants.has('Fallback text')).toBe(false);
        expect(variants.size).toBe(VOICE_PERSONA_IDS.length);
        for (const text of variants) {
          expect(text.trim().length).toBeGreaterThan(0);
          expect(text.length).toBeLessThanOrEqual(160);
          expect(/[\u0000-\u001F\u007F]/.test(text)).toBe(false);
        }
      }
    }
  });

  it('rotates cue variations deterministically from cue.id numeric suffix across all 7 personas', () => {
    const allCueKeys = [
      'left_guard_drop',
      'right_guard_drop',
      'left_guard_drop_punching',
      'right_guard_drop_punching',
      'guard_drop_punching',
      'left_heavy',
      'right_heavy',
      'combo_flurry',
      'single_shots',
      'post_combo_head',
      'static_head',
      'crossed_feet',
      'flat_footed',
      'inactivity_lull',
      'good_rhythm',
      'warning_30s',
      'warning_10s',
    ] as const;

    for (const persona of VOICE_PERSONA_IDS) {
      for (const issueKey of allCueKeys) {
        const make = (id: string): CoachingCue => ({
          id,
          category: 'guard',
          priority: 'high',
          text: 'Fallback',
          timestampMs: 1000,
          issueKey,
        });

        const v1 = formatCueForPersona(make(`${issueKey}-1`), persona);
        const v2 = formatCueForPersona(make(`${issueKey}-2`), persona);
        const v3 = formatCueForPersona(make(`${issueKey}-3`), persona);
        const v4 = formatCueForPersona(make(`${issueKey}-4`), persona);
        const v0 = formatCueForPersona(make(`${issueKey}-0`), persona);
        const vNoNum = formatCueForPersona(make('preview-cue'), persona);
        const vHuge = formatCueForPersona(
          make(`${issueKey}-99999999999999999991`),
          persona,
        );

        // Deterministic for identical IDs
        expect(formatCueForPersona(make(`${issueKey}-2`), persona)).toBe(v2);
        // Rotates cleanly across all 3 pool variations and wraps at -4
        expect(new Set([v1, v2, v3]).size).toBe(3);
        expect(v4).toBe(v1);
        expect(v0).toBe(v1);
        expect(vNoNum).toBe(v1);
        expect(vHuge.length).toBeLessThanOrEqual(160);
      }
    }

    // Verify side-specific observation phrasing
    const rightPunchDrop = formatCueForPersona(
      {
        id: 'right_guard_drop_punching-1',
        category: 'guard',
        priority: 'high',
        text: 'Fallback',
        timestampMs: 1000,
        issueKey: 'right_guard_drop_punching',
      },
      'default_male',
    );
    expect(rightPunchDrop.toLowerCase()).toContain('right');
    expect(rightPunchDrop.toLowerCase()).toContain('left');

    const leftHeavy = formatCueForPersona(
      {
        id: 'left_heavy-1',
        category: 'lull',
        priority: 'medium',
        text: 'Fallback',
        timestampMs: 2000,
        issueKey: 'left_heavy',
      },
      'calm_technician',
    );
    expect(leftHeavy.toLowerCase()).toContain('left');
    expect(leftHeavy.toLowerCase()).toContain('right');
  });

  it('exports primary persona cue phrases aligned with formatCueForPersona and <= 160 chars', () => {
    const customPhrases = getPrimaryPersonaCuePhrases();
    expect(customPhrases).toHaveLength(17);
    expect(new Set(customPhrases).size).toBe(17);
    for (const phrase of customPhrases) {
      expect(phrase.trim().length).toBeGreaterThan(0);
      expect(phrase.length).toBeLessThanOrEqual(160);
    }
    expect(customPhrases).toContain(
      formatCueForPersona(
        {
          id: 'left_guard_drop-1',
          category: 'guard',
          priority: 'high',
          text: 'fallback',
          timestampMs: 0,
          issueKey: 'left_guard_drop',
        },
        'custom',
      ),
    );

    const oldSchoolPhrases = getPrimaryPersonaCuePhrases('old_school_cornerman');
    expect(oldSchoolPhrases).toHaveLength(17);
    expect(oldSchoolPhrases).not.toEqual(customPhrases);
  });
});

describe('NoopVoiceAdapter', () => {
  it('implements VoiceAdapter cleanly without errors', async () => {
    const adapter = new NoopVoiceAdapter();
    expect(adapter.id).toBe('noop');
    expect(adapter.isSupported()).toBe(true);
    expect(() => adapter.unlock()).not.toThrow();
    await expect(adapter.speak('Keep hands up')).resolves.toBeUndefined();
    expect(() => adapter.stop()).not.toThrow();
  });
});

describe('HttpTtsVoiceAdapter', () => {
  it('rejects invalid or missing endpoints via isSupported and speak', async () => {
    const fakeFetch: FetchLike = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
    }));

    const unsafe = new HttpTtsVoiceAdapter({
      endpoint: 'javascript:alert(1)',
      fetch: fakeFetch,
    });
    expect(unsafe.isSupported()).toBe(false);
    await expect(unsafe.speak('Hands up')).rejects.toThrow();
    expect(fakeFetch).not.toHaveBeenCalled();

    const relativeBypass = new HttpTtsVoiceAdapter({
      endpoint: '/\\evil.example.com/tts',
      fetch: fakeFetch,
    });
    expect(relativeBypass.isSupported()).toBe(false);
  });

  it('posts synthesized speech payload and forwards audio buffer', async () => {
    const audioReceived: ArrayBuffer[] = [];
    const sampleBuffer = new ArrayBuffer(8);
    let capturedHeaders: Record<string, string> | undefined;
    let capturedBody: string | undefined;

    const fakeFetch: FetchLike = async (_url, init) => {
      capturedHeaders = init?.headers;
      capturedBody = init?.body;
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => sampleBuffer,
      };
    };

    const adapter = new HttpTtsVoiceAdapter({
      endpoint: 'https://tts.example.com/speak',
      apiKey: 'secret-key',
      fetch: fakeFetch,
      onAudioPayload: (buf) => {
        audioReceived.push(buf);
      },
    });

    expect(adapter.isSupported()).toBe(true);
    await adapter.speak('Keep that jab crisp', {
      persona: 'old_school_cornerman',
    });

    expect(capturedHeaders?.Authorization).toBe('Bearer secret-key');
    expect(JSON.parse(capturedBody ?? '{}')).toMatchObject({
      text: 'Keep that jab crisp',
      persona: 'old_school_cornerman',
      rate: VOICE_PERSONAS.old_school_cornerman.rate,
      pitch: VOICE_PERSONAS.old_school_cornerman.pitch,
    });
    expect(audioReceived).toEqual([sampleBuffer]);

    // Blank text is skipped cleanly
    await adapter.speak('   ');
    expect(audioReceived).toHaveLength(1);
  });

  it('handles HTTP failures, timeouts, and stop() cancellation cleanly', async () => {
    vi.useFakeTimers();

    const failingAdapter = new HttpTtsVoiceAdapter({
      endpoint: '/api/tts',
      fetch: async () => ({
        ok: false,
        status: 503,
        json: async () => ({}),
      }),
    });
    await expect(failingAdapter.speak('Hands up')).rejects.toThrow('503');

    let abortedOnStop = false;
    const hangingFetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          abortedOnStop = true;
          reject(new Error('Aborted'));
        });
      });

    const timeoutAdapter = new HttpTtsVoiceAdapter({
      endpoint: 'https://tts.example.com/speak',
      fetch: hangingFetch,
      timeoutMs: 1000,
    });

    const pending = timeoutAdapter.speak('Move your head');
    const assertion = expect(pending).rejects.toThrow(/Aborted|timed out/);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(abortedOnStop).toBe(true);

    // Explicit stop() aborts active request
    abortedOnStop = false;
    const stopPending = timeoutAdapter.speak('Stay sharp');
    const stopAssertion = expect(stopPending).rejects.toThrow(/aborted/i);
    timeoutAdapter.stop();
    await stopAssertion;
    expect(abortedOnStop).toBe(true);
  });

  it('prevents onAudioPayload when stop() is called even if fetch ignores AbortSignal, and aborts concurrent non-interrupting calls', async () => {
    vi.useFakeTimers();

    const audioPlayed: number[] = [];
    let callIdx = 0;

    // Fake fetch that completely ignores AbortSignal
    const signalIgnoringFetch: FetchLike = () =>
      new Promise((resolve) => {
        const myId = ++callIdx;
        setTimeout(() => {
          resolve({
            ok: true,
            status: 200,
            json: async () => ({}),
            arrayBuffer: async () => new ArrayBuffer(myId),
          });
        }, 30);
      });

    const adapter = new HttpTtsVoiceAdapter({
      endpoint: 'https://tts.example.com/speak',
      fetch: signalIgnoringFetch,
      onAudioPayload: (buf) => {
        audioPlayed.push(buf.byteLength);
      },
    });

    // Repro A: stop() called while fetch/arrayBuffer ignores signal
    const p1 = adapter.speak('first');
    const p1Assert = expect(p1).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(10);
    adapter.stop();
    await p1Assert;
    await vi.advanceTimersByTimeAsync(50);
    expect(audioPlayed).toEqual([]);

    // Repro B: concurrent speak(..., { interrupt: false }) tracked and aborted together
    const c1 = adapter.speak('one', { interrupt: false });
    const c2 = adapter.speak('two', { interrupt: false });
    const c1Assert = expect(c1).rejects.toThrow('aborted');
    const c2Assert = expect(c2).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(10);
    adapter.stop();
    await Promise.all([c1Assert, c2Assert]);
    await vi.advanceTimersByTimeAsync(50);
    expect(audioPlayed).toEqual([]);
  });

  it('falls back to configured endpoint when customEndpoint is empty/whitespace and guards prototype-key persona lookups', async () => {
    const calledUrls: string[] = [];
    const adapter = new HttpTtsVoiceAdapter({
      endpoint: 'https://tts.example.com/default',
      fetch: async (url) => {
        calledUrls.push(url);
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });

    await adapter.speak('Hands up', { customEndpoint: '' });
    await adapter.speak('Hands up', { customEndpoint: '   ' });
    expect(calledUrls).toEqual([
      'https://tts.example.com/default',
      'https://tts.example.com/default',
    ]);

    await expect(
      adapter.speak('Hands up', { customEndpoint: 'javascript:alert(1)' }),
    ).rejects.toThrow('missing or invalid');

    const cue: CoachingCue = {
      id: 'c-proto',
      category: 'guard',
      priority: 'high',
      text: 'Fallback cue text',
      timestampMs: 0,
      issueKey: 'toString',
    };
    expect(formatCueForPersona(cue, 'constructor' as never)).toBe(
      'Fallback cue text',
    );
  });

  it('sends valid voiceProfileId and X-Boxing-Mate-Pin header and triggers onUnauthorized on 401', async () => {
    const calls: Array<{ headers?: Record<string, string>; body?: string }> = [];
    const onUnauthorized = vi.fn();
    let activePin: string | null = '  4829  ';

    const adapter = new HttpTtsVoiceAdapter({
      endpoint: '/boxingmate/api/tts',
      getAccessPin: () => activePin,
      onUnauthorized,
      fetch: async (_url, init) => {
        calls.push({ headers: init?.headers, body: init?.body });
        if (calls.length === 2) {
          return { ok: false, status: 401, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });

    await adapter.speak('Snap the jab!', {
      persona: 'custom',
      voiceProfileId: 'vp_0123456789abcdef',
    });
    expect(calls[0].headers?.['X-Boxing-Mate-Pin']).toBe('4829');
    expect(JSON.parse(calls[0].body ?? '{}').voiceProfileId).toBe(
      'vp_0123456789abcdef',
    );
    expect(onUnauthorized).not.toHaveBeenCalled();

    // Control-char PIN omitted and invalid voiceProfileId omitted; 401 invokes onUnauthorized
    activePin = '4829\n';
    await expect(
      adapter.speak('Guard high!', {
        persona: 'custom',
        voiceProfileId: '../evil',
      }),
    ).rejects.toThrow('401');
    expect(calls[1].headers?.['X-Boxing-Mate-Pin']).toBeUndefined();
    expect(JSON.parse(calls[1].body ?? '{}').voiceProfileId).toBeUndefined();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('never leaks X-Boxing-Mate-Pin or triggers onUnauthorized for external third-party TTS URLs', async () => {
    const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
    const onUnauthorized = vi.fn();
    const adapter = new HttpTtsVoiceAdapter({
      endpoint: 'https://thirdparty.example.com/direct-tts',
      getAccessPin: () => 'SECRET-MAC-PIN-4829',
      onUnauthorized,
      fetch: async (url, init) => {
        calls.push({ url, headers: init?.headers });
        return { ok: false, status: 401, json: async () => ({}) };
      },
    });

    await expect(adapter.speak('Hands up')).rejects.toThrow('401');
    await expect(
      adapter.speak('Move head', {
        customEndpoint: 'https://other.example.com/override-tts',
      }),
    ).rejects.toThrow('401');

    expect(calls).toHaveLength(2);
    expect(calls[0].headers?.['X-Boxing-Mate-Pin']).toBeUndefined();
    expect(calls[1].headers?.['X-Boxing-Mate-Pin']).toBeUndefined();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
