import { afterEach, describe, expect, it, vi } from 'vitest';
import { VOICE_PERSONA_IDS, type CoachingCue, type FetchLike } from '../types';
import {
  HttpTtsVoiceAdapter,
  NoopVoiceAdapter,
  VOICE_PERSONAS,
  VOICE_PERSONA_LIST,
  formatCueForPersona,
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
      'single_shots',
      'guard_drop_punching',
      'post_combo_head',
      'crossed_feet',
      'flat_footed',
    ]) {
      const cue: CoachingCue = {
        id: `k-${issueKey}`,
        category:
          issueKey === 'crossed_feet' || issueKey === 'flat_footed'
            ? 'footwork'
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
        expect(text.length).toBeLessThanOrEqual(160);
      }
    }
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
});
