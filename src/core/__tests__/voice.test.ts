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
  it('defines frozen presets for all 5 VoicePersonaIds', () => {
    expect(VOICE_PERSONA_LIST).toHaveLength(VOICE_PERSONA_IDS.length);
    for (const id of VOICE_PERSONA_IDS) {
      const def = VOICE_PERSONAS[id];
      expect(def.id).toBe(id);
      expect(def.name.length).toBeGreaterThan(0);
      expect(def.description.length).toBeGreaterThan(0);
      expect(def.pitch).toBeGreaterThan(0);
      expect(def.rate).toBeGreaterThan(0);
      expect(Object.isFrozen(def)).toBe(true);
    }
    expect(Object.isFrozen(VOICE_PERSONAS)).toBe(true);
    expect(Object.isFrozen(VOICE_PERSONA_LIST)).toBe(true);
  });

  it('formats cues distinctly per persona and falls back to cue.text when unmapped', () => {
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

    expect(oldSchool).not.toBe(technician);
    expect(technician).not.toBe(female);
    expect(oldSchool.toLowerCase()).toContain('kid');
    expect(technician.toLowerCase()).toContain('cheekbone');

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
    const stopAssertion = expect(stopPending).rejects.toThrow('Aborted');
    timeoutAdapter.stop();
    await stopAssertion;
    expect(abortedOnStop).toBe(true);
  });
});
