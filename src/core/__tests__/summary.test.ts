import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DeterministicSummaryAdapter,
  HttpLlmSummaryAdapter,
} from '../summary';
import {
  VOICE_PERSONA_IDS,
  type FetchLike,
  type RoundTelemetry,
} from '../types';

afterEach(() => {
  vi.useRealTimers();
});

function makeTelemetry(overrides: Partial<RoundTelemetry> = {}): RoundTelemetry {
  return {
    roundDurationSeconds: 180,
    elapsedSeconds: 180,
    totalPunches: 96,
    leftPunches: 54,
    rightPunches: 42,
    punchEvents: [],
    punchesPerMinute: 32,
    earlyHalfPpm: 38,
    lateHalfPpm: 26,
    paceDropOffPercent: 31.6,
    guardDisciplinePercent: 81.5,
    guardDropCount: 3,
    leftGuardDropCount: 2,
    rightGuardDropCount: 1,
    guardDropEvents: [],
    lullCount: 1,
    longestLullSeconds: 6.2,
    headMovementVariance: 0.0012,
    headMovementRating: 'low',
    cuesDelivered: [],
    ...overrides,
  };
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

describe('DeterministicSummaryAdapter', () => {
  it('generates a 15-25s (~40-65 word) persona-flavored breakdown and complete scorecard', async () => {
    const adapter = new DeterministicSummaryAdapter();
    expect(adapter.id).toBe('deterministic');

    const telemetry = makeTelemetry();
    for (const persona of VOICE_PERSONA_IDS) {
      const summary = await adapter.generateSummary({ telemetry, persona });

      expect(summary.source).toBe('deterministic');
      expect(summary.persona).toBe(persona);
      expect(summary.headline.length).toBeGreaterThan(0);
      expect(summary.strengths.length).toBeGreaterThanOrEqual(1);
      expect(summary.improvements.length).toBeGreaterThanOrEqual(1);
      expect(summary.improvements.length).toBeLessThanOrEqual(2);

      const words = countWords(summary.spokenText);
      expect(words).toBeGreaterThanOrEqual(35);
      expect(words).toBeLessThanOrEqual(68);

      expect(summary.scorecard).toMatchObject({
        roundDurationSeconds: 180,
        elapsedSeconds: 180,
        totalPunches: 96,
        leftPunches: 54,
        rightPunches: 42,
        guardDisciplinePercent: 81.5,
        paceDropOffPercent: 31.6,
        guardDrops: 3,
        lulls: 1,
        headMovement: 'low',
      });
      expect(summary.scorecard.grade).toMatch(/^[A-F][+-]?$/);
    }
  });

  it('handles zero-punch and short early-ended rounds cleanly without NaN', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const zeroRound = makeTelemetry({
      roundDurationSeconds: 60,
      elapsedSeconds: 14.3,
      totalPunches: 0,
      leftPunches: 0,
      rightPunches: 0,
      punchesPerMinute: 0,
      earlyHalfPpm: 0,
      lateHalfPpm: 0,
      paceDropOffPercent: 0,
      guardDisciplinePercent: 100,
      guardDropCount: 0,
      leftGuardDropCount: 0,
      rightGuardDropCount: 0,
      lullCount: 2,
      headMovementVariance: 0,
      headMovementRating: 'low',
    });

    const summary = await adapter.generateSummary({
      telemetry: zeroRound,
      persona: 'calm_technician',
    });

    expect(summary.spokenText).toContain('14s');
    expect(summary.spokenText).not.toContain('NaN');
    expect(summary.scorecard.grade).toBe('D');
    expect(summary.improvements.length).toBeGreaterThanOrEqual(1);
  });

  it('awards top grade and positive strengths for crisp high-output disciplined rounds', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const sharpRound = makeTelemetry({
      totalPunches: 180,
      leftPunches: 100,
      rightPunches: 80,
      punchesPerMinute: 60,
      earlyHalfPpm: 58,
      lateHalfPpm: 62,
      paceDropOffPercent: 0,
      guardDisciplinePercent: 96,
      guardDropCount: 0,
      leftGuardDropCount: 0,
      rightGuardDropCount: 0,
      lullCount: 0,
      headMovementVariance: 0.02,
      headMovementRating: 'high',
    });

    const summary = await adapter.generateSummary({
      telemetry: sharpRound,
      persona: 'default_male',
    });

    expect(summary.scorecard.grade).toBe('A');
    expect(summary.headline).toContain('(A)');
    expect(summary.strengths.length).toBe(3);
  });
});

describe('HttpLlmSummaryAdapter', () => {
  it('returns validated LLM summary while preserving authoritative scorecard metrics', async () => {
    const telemetry = makeTelemetry();
    const fakeFetch: FetchLike = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        headline: 'Crisp Jab Control',
        spokenText: 'Strong first half. Keep that rear hand glued to your cheek late.',
        strengths: ['Consistent jab volume'],
        improvements: ['Tighten right guard late'],
        scorecard: {
          totalPunches: 9999, // Untrusted LLM number must be ignored
          grade: 'B',
        },
      }),
    });

    const adapter = new HttpLlmSummaryAdapter({
      endpoint: 'https://llm.example.com/summary',
      apiKey: 'test-token',
      fetch: fakeFetch,
    });

    const summary = await adapter.generateSummary({
      telemetry,
      persona: 'old_school_cornerman',
    });

    expect(summary.source).toBe('llm');
    expect(summary.headline).toBe('Crisp Jab Control');
    expect(summary.scorecard.totalPunches).toBe(96);
    expect(summary.scorecard.grade).toBe('B');
  });

  it('falls back cleanly to DeterministicSummaryAdapter when unconfigured, offline, HTTP error, timed out, or invalid payload', async () => {
    const telemetry = makeTelemetry();

    // 1. Unconfigured / unsafe URL
    const unconfigured = new HttpLlmSummaryAdapter({
      endpoint: 'javascript:alert(1)',
    });
    const fallback1 = await unconfigured.generateSummary({
      telemetry,
      persona: 'default_male',
    });
    expect(fallback1.source).toBe('deterministic');

    // 2. HTTP 500
    const httpError = new HttpLlmSummaryAdapter({
      endpoint: 'https://llm.example.com/summary',
      fetch: async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
      }),
    });
    const fallback2 = await httpError.generateSummary({
      telemetry,
      persona: 'default_female',
    });
    expect(fallback2.source).toBe('deterministic');

    // 3. Offline / rejected fetch
    const offline = new HttpLlmSummaryAdapter({
      endpoint: 'https://llm.example.com/summary',
      fetch: async () => {
        throw new Error('Network offline');
      },
    });
    const fallback3 = await offline.generateSummary({
      telemetry,
      persona: 'calm_technician',
    });
    expect(fallback3.source).toBe('deterministic');

    // 4. Invalid / malformed JSON shape
    const malformed = new HttpLlmSummaryAdapter({
      endpoint: 'https://llm.example.com/summary',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ headline: '', strengths: [] }),
      }),
    });
    const fallback4 = await malformed.generateSummary({
      telemetry,
      persona: 'custom',
    });
    expect(fallback4.source).toBe('deterministic');

    // 5. Timeout falls back cleanly
    vi.useFakeTimers();
    const timedOut = new HttpLlmSummaryAdapter({
      endpoint: 'https://llm.example.com/summary',
      timeoutMs: 1000,
      fetch: () => new Promise(() => {}),
    });
    const promise = timedOut.generateSummary({
      telemetry,
      persona: 'old_school_cornerman',
    });
    await vi.advanceTimersByTimeAsync(1000);
    const fallback5 = await promise;
    expect(fallback5.source).toBe('deterministic');

    // 6. Control characters in LLM payload are rejected and fall back cleanly
    const controlCharsPayload = new HttpLlmSummaryAdapter({
      endpoint: 'https://llm.example.com/summary',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          headline: 'Good round\u0000\x1b[31m',
          spokenText: 'Stay sharp\r\n\u0000',
          strengths: ['Good pace'],
          improvements: ['Keep guard high'],
        }),
      }),
    });
    const fallback6 = await controlCharsPayload.generateSummary({
      telemetry,
      persona: 'default_male',
    });
    expect(fallback6.source).toBe('deterministic');

    const controlCharsInArray = new HttpLlmSummaryAdapter({
      endpoint: 'https://llm.example.com/summary',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          headline: 'Good round',
          spokenText: 'Stay sharp next round.',
          strengths: ['Good\x1b[0m pace'],
          improvements: ['Keep guard high'],
        }),
      }),
    });
    const fallback7 = await controlCharsInArray.generateSummary({
      telemetry,
      persona: 'default_male',
    });
    expect(fallback7.source).toBe('deterministic');
  });

  it('uses configured endpoint when customEndpoint is empty/whitespace and rejects unsafe non-empty override', async () => {
    const telemetry = makeTelemetry();
    const calledUrls: string[] = [];
    const adapter = new HttpLlmSummaryAdapter({
      endpoint: 'https://llm.example.com/summary',
      fetch: async (url) => {
        calledUrls.push(url);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            headline: 'Solid Round',
            spokenText: 'Nice work keeping the jab busy.',
            strengths: ['Active jab'],
            improvements: ['Head movement'],
          }),
        };
      },
    });

    const resEmpty = await adapter.generateSummary({
      telemetry,
      persona: 'default_male',
      customEndpoint: '',
    });
    const resSpaces = await adapter.generateSummary({
      telemetry,
      persona: 'default_male',
      customEndpoint: '   ',
    });
    expect(resEmpty.source).toBe('llm');
    expect(resSpaces.source).toBe('llm');
    expect(calledUrls).toEqual([
      'https://llm.example.com/summary',
      'https://llm.example.com/summary',
    ]);

    const resUnsafe = await adapter.generateSummary({
      telemetry,
      persona: 'default_male',
      customEndpoint: 'javascript:alert(1)',
    });
    expect(resUnsafe.source).toBe('deterministic');
  });

  it('sanitizes external NaN/Infinity telemetry and formats singular punch grammar in DeterministicSummaryAdapter', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const weirdTelemetry = makeTelemetry({
      elapsedSeconds: NaN,
      totalPunches: 1,
      leftPunches: 1,
      rightPunches: 0,
      punchesPerMinute: Infinity,
      guardDisciplinePercent: NaN,
      paceDropOffPercent: Infinity,
    });

    const summary = await adapter.generateSummary({
      telemetry: weirdTelemetry,
      persona: 'default_male',
    });

    expect(summary.spokenText).toContain('1 punch,');
    expect(summary.spokenText).not.toContain('NaN');
    expect(summary.spokenText).not.toContain('Infinity');
    expect(Number.isFinite(summary.scorecard.elapsedSeconds)).toBe(true);
    expect(Number.isFinite(summary.scorecard.punchesPerMinute)).toBe(true);
  });

  it('clamps extreme finite telemetry (1e308) so scorecard never overflows to Infinity or serializes null', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const extremeTelemetry = makeTelemetry({
      elapsedSeconds: 1e308,
      punchesPerMinute: 1e308,
      paceDropOffPercent: 1e308,
      totalPunches: 1e308,
    });

    const summary = await adapter.generateSummary({
      telemetry: extremeTelemetry,
      persona: 'default_male',
    });

    expect(Number.isFinite(summary.scorecard.elapsedSeconds)).toBe(true);
    expect(Number.isFinite(summary.scorecard.punchesPerMinute)).toBe(true);
    expect(Number.isFinite(summary.scorecard.paceDropOffPercent)).toBe(true);
    expect(Number.isFinite(summary.scorecard.totalPunches)).toBe(true);

    const parsed = JSON.parse(JSON.stringify(summary)) as typeof summary;
    expect(typeof parsed.scorecard.elapsedSeconds).toBe('number');
    expect(typeof parsed.scorecard.punchesPerMinute).toBe('number');
    expect(typeof parsed.scorecard.paceDropOffPercent).toBe('number');
  });
});
