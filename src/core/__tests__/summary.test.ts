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

function assertConciseSummary(summary: {
  headline: string;
  strengths: string[];
  improvements: string[];
  spokenText: string;
}): void {
  expect(countWords(summary.headline)).toBeGreaterThan(0);
  expect(countWords(summary.headline)).toBeLessThanOrEqual(10);
  expect(summary.strengths.length).toBeGreaterThanOrEqual(1);
  expect(summary.strengths.length).toBeLessThanOrEqual(2);
  for (const bullet of summary.strengths) {
    expect(countWords(bullet)).toBeGreaterThan(0);
    expect(countWords(bullet)).toBeLessThanOrEqual(14);
  }
  expect(summary.improvements.length).toBeGreaterThanOrEqual(1);
  expect(summary.improvements.length).toBeLessThanOrEqual(2);
  for (const bullet of summary.improvements) {
    expect(countWords(bullet)).toBeGreaterThan(0);
    expect(countWords(bullet)).toBeLessThanOrEqual(16);
  }
  const spokenWords = countWords(summary.spokenText);
  expect(spokenWords).toBeGreaterThanOrEqual(10);
  expect(spokenWords).toBeLessThanOrEqual(30);
}

describe('DeterministicSummaryAdapter', () => {
  it('generates concise, persona-flavored feedback (<=10w headline, 1-2 bullets, <=30w spokenText) and complete scorecard', async () => {
    const adapter = new DeterministicSummaryAdapter();
    expect(adapter.id).toBe('deterministic');

    const telemetry = makeTelemetry();
    const bannedCliches = [
      'good job overall',
      'keep working hard',
      'nice effort',
      'great round',
    ];
    const scripts = new Set<string>();

    for (const persona of VOICE_PERSONA_IDS) {
      const summary = await adapter.generateSummary({ telemetry, persona });

      expect(summary.source).toBe('deterministic');
      expect(summary.persona).toBe(persona);
      assertConciseSummary(summary);

      const lowerSpoken = summary.spokenText.toLowerCase();
      for (const cliche of bannedCliches) {
        expect(lowerSpoken).not.toContain(cliche);
      }
      scripts.add(summary.spokenText);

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

    // All 7 personas generate genuinely distinct coaching voice phrasing
    expect(scripts.size).toBe(VOICE_PERSONA_IDS.length);
  });

  it('handles zero-punch and short early-ended rounds cleanly without NaN', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const zeroRound = makeTelemetry({
      roundDurationSeconds: 15,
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

    assertConciseSummary(summary);
    expect(summary.spokenText).toContain('14s');
    expect(summary.spokenText).not.toContain('NaN');
    expect(summary.scorecard.roundDurationSeconds).toBe(15);
    expect(summary.scorecard.grade).toBe('D');
  });

  it('awards top grade and up to 2 crisp strengths for high-output disciplined rounds', async () => {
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

    assertConciseSummary(summary);
    expect(summary.scorecard.grade).toBe('A');
    expect(summary.headline).toContain('(A)');
    expect(summary.strengths.length).toBe(2);
  });

  it('diagnoses guard drops while punching, single-shot rhythm, and post-combo head exits concisely', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const flawedRound = makeTelemetry({
      roundDurationSeconds: 120,
      elapsedSeconds: 120,
      totalPunches: 64,
      leftPunches: 44,
      rightPunches: 20,
      punchesPerMinute: 32,
      guardDisciplinePercent: 78,
      guardDropCount: 4,
      leftGuardDropCount: 1,
      rightGuardDropCount: 3,
      guardDropsWhilePunching: 3,
      guardDropsIdle: 1,
      dominantGuardDropSide: 'right',
      lateRoundGuardDrops: 2,
      comboCount: 1,
      longestCombo: 2,
      singleShotRatio: 0.78,
      avgComboLength: 2,
      openingPacePpm: 42,
      midPacePpm: 24,
      finishPacePpm: 30,
      postComboHeadMovementPercent: 18,
      headMovementRating: 'low',
    });

    const summary = await adapter.generateSummary({
      telemetry: flawedRound,
      persona: 'old_school_cornerman',
    });

    assertConciseSummary(summary);
    expect(summary.spokenText).toContain('Time, kid!');
    expect(summary.spokenText.toLowerCase()).toContain('right hand dropped');
    expect(summary.spokenText.toLowerCase()).toContain('counter hook');
    expect(
      summary.improvements.some(
        (item) =>
          item.toLowerCase().includes('right hand dropped') &&
          item.toLowerCase().includes('counter hook'),
      ),
    ).toBe(true);
    expect(
      summary.improvements.some((item) => item.includes('78%') && item.includes('1-2-3')),
    ).toBe(true);
  });

  it('highlights combo flurries, strong 3-phase finish, and late-round guard fade concisely', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const flurryRound = makeTelemetry({
      roundDurationSeconds: 90,
      elapsedSeconds: 90,
      totalPunches: 84,
      leftPunches: 46,
      rightPunches: 38,
      punchesPerMinute: 56,
      earlyHalfPpm: 46,
      lateHalfPpm: 66,
      paceDropOffPercent: 0,
      guardDisciplinePercent: 82,
      guardDropCount: 2,
      leftGuardDropCount: 2,
      rightGuardDropCount: 0,
      guardDropsWhilePunching: 0,
      guardDropsIdle: 2,
      dominantGuardDropSide: 'left',
      lateRoundGuardDrops: 2,
      comboCount: 7,
      longestCombo: 4,
      singleShotRatio: 0.14,
      avgComboLength: 3.4,
      openingPacePpm: 42,
      midPacePpm: 54,
      finishPacePpm: 72,
      postComboHeadMovementPercent: 80,
      headMovementRating: 'high',
      lullCount: 0,
    });

    const summary = await adapter.generateSummary({
      telemetry: flurryRound,
      persona: 'default_female',
    });

    assertConciseSummary(summary);
    expect(summary.strengths.some((s) => s.includes('7 combos') && s.includes('4 punches'))).toBe(true);
    expect(summary.strengths.some((s) => s.includes('72 PPM') && s.includes('42 PPM'))).toBe(true);
    expect(summary.improvements.some((i) => i.toLowerCase().includes('final third'))).toBe(true);
  });

  it('defaults legacy telemetry footwork fields gracefully without inventing footwork criticism', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const legacy = makeTelemetry();
    const summary = await adapter.generateSummary({
      telemetry: legacy,
      persona: 'default_male',
    });

    assertConciseSummary(summary);
    expect(summary.scorecard.footworkRating).toBe('untracked');
    expect(summary.scorecard.stanceBalancePercent).toBe(100);
    expect(summary.scorecard.detectedStance).toBe('unknown');
    const combinedText = [
      summary.spokenText,
      ...summary.strengths,
      ...summary.improvements,
    ]
      .join(' ')
      .toLowerCase();
    expect(combinedText).not.toContain('crossed');
    expect(combinedText).not.toContain('flat-footed');
    expect(combinedText).not.toContain('ankles together');
  });

  it('weaves crossed-feet, flat-footed, and sharp footwork insights concisely across all 7 personas', async () => {
    const adapter = new DeterministicSummaryAdapter();

    // 1. Crossed feet -> prescribes lead-foot-first drill & cites balance
    const crossedTelemetry = makeTelemetry({
      guardDisciplinePercent: 94,
      guardDropCount: 0,
      leftGuardDropCount: 0,
      rightGuardDropCount: 0,
      headMovementRating: 'moderate',
      postComboHeadMovementPercent: 65,
      lullCount: 0,
      paceDropOffPercent: 10,
      footworkRating: 'active',
      footworkTrackedPercent: 98,
      stanceBalancePercent: 78,
      crossedFeetCount: 3,
      flatFootedCount: 0,
      detectedStance: 'orthodox',
    });

    for (const persona of VOICE_PERSONA_IDS) {
      const summary = await adapter.generateSummary({
        telemetry: crossedTelemetry,
        persona,
      });
      assertConciseSummary(summary);
      expect(summary.scorecard.footworkRating).toBe('active');
      expect(summary.scorecard.stanceBalancePercent).toBe(78);
      expect(summary.scorecard.detectedStance).toBe('orthodox');
      expect(
        summary.improvements.some((item) =>
          item.toLowerCase().includes('step lead foot first'),
        ),
      ).toBe(true);
      expect(summary.spokenText.toLowerCase()).toContain('crossed feet 3 times');
    }

    // 2. Flat-footed -> prescribes balls-of-feet pivot drill
    const flatTelemetry = makeTelemetry({
      guardDisciplinePercent: 94,
      guardDropCount: 0,
      leftGuardDropCount: 0,
      rightGuardDropCount: 0,
      headMovementRating: 'moderate',
      postComboHeadMovementPercent: 65,
      lullCount: 0,
      paceDropOffPercent: 10,
      comboCount: 4,
      singleShotRatio: 0.2,
      footworkRating: 'flat',
      footworkTrackedPercent: 95,
      stanceBalancePercent: 96,
      crossedFeetCount: 0,
      flatFootedCount: 2,
      detectedStance: 'southpaw',
    });

    for (const persona of VOICE_PERSONA_IDS) {
      const summary = await adapter.generateSummary({
        telemetry: flatTelemetry,
        persona,
      });
      assertConciseSummary(summary);
      expect(summary.scorecard.footworkRating).toBe('flat');
      expect(summary.scorecard.detectedStance).toBe('southpaw');
      expect(
        summary.improvements.some((item) =>
          item.toLowerCase().includes('balls of your feet'),
        ),
      ).toBe(true);
      expect(summary.spokenText.toLowerCase()).toContain('flat');
    }

    // 3. Sharp footwork -> praised in strengths & spoken script
    const sharpFootworkTelemetry = makeTelemetry({
      totalPunches: 120,
      leftPunches: 68,
      rightPunches: 52,
      punchesPerMinute: 40,
      earlyHalfPpm: 40,
      lateHalfPpm: 40,
      paceDropOffPercent: 0,
      guardDisciplinePercent: 95,
      guardDropCount: 0,
      leftGuardDropCount: 0,
      rightGuardDropCount: 0,
      lullCount: 0,
      headMovementRating: 'moderate',
      postComboHeadMovementPercent: 65,
      comboCount: 0,
      footworkRating: 'sharp',
      footworkTrackedPercent: 100,
      stanceBalancePercent: 98,
      crossedFeetCount: 0,
      flatFootedCount: 0,
      detectedStance: 'orthodox',
    });
    const sharpSummary = await adapter.generateSummary({
      telemetry: sharpFootworkTelemetry,
      persona: 'calm_technician',
    });
    assertConciseSummary(sharpSummary);
    expect(
      sharpSummary.strengths.some(
        (s) => s.toLowerCase().includes('sharp') && s.toLowerCase().includes('98%'),
      ),
    ).toBe(true);
    expect(sharpSummary.spokenText.toLowerCase()).toContain('sharp orthodox footwork');

    // 4. Adversarial NaN/Infinity & contradictory untracked footwork telemetry sanitizes cleanly
    const weirdFootwork = await adapter.generateSummary({
      telemetry: makeTelemetry({
        footworkRating: 'invalid' as never,
        footworkTrackedPercent: NaN,
        stanceBalancePercent: Infinity,
        crossedFeetCount: -3,
        flatFootedCount: NaN,
        detectedStance: 'invalid' as never,
        keyMoments: [{ timestampSec: 12, type: 'footwork', detail: 'Feet crossed (1x)' }],
      }),
      persona: 'default_male',
    });
    assertConciseSummary(weirdFootwork);
    expect(weirdFootwork.scorecard.footworkRating).toBe('untracked');
    expect(weirdFootwork.scorecard.stanceBalancePercent).toBe(100);
    expect(weirdFootwork.scorecard.detectedStance).toBe('unknown');
    expect(weirdFootwork.spokenText).not.toContain('NaN');

    const contradictoryUntracked = await adapter.generateSummary({
      telemetry: makeTelemetry({
        footworkRating: 'untracked',
        footworkTrackedPercent: 2,
        stanceBalancePercent: 0,
        crossedFeetCount: 4,
        flatFootedCount: 2,
        detectedStance: 'orthodox',
        keyMoments: [{ timestampSec: 19.6, type: 'footwork', detail: 'Feet crossed (1x)' }],
      }),
      persona: 'old_school_cornerman',
    });
    assertConciseSummary(contradictoryUntracked);
    expect(contradictoryUntracked.scorecard.footworkRating).toBe('untracked');
    expect(contradictoryUntracked.scorecard.stanceBalancePercent).toBe(100);
    expect(contradictoryUntracked.scorecard.detectedStance).toBe('unknown');
    expect(contradictoryUntracked.spokenText.toLowerCase()).not.toContain('crossed');
    expect(contradictoryUntracked.improvements.join(' ').toLowerCase()).not.toContain('crossed');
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

  it('sanitizes NaN/Infinity/1e308 on enriched optional telemetry fields cleanly', async () => {
    const adapter = new DeterministicSummaryAdapter();
    const weirdEnriched = makeTelemetry({
      comboCount: NaN,
      longestCombo: Infinity,
      singleShotRatio: NaN,
      avgComboLength: 1e308,
      guardDropsWhilePunching: -5,
      lateRoundGuardDrops: Infinity,
      openingPacePpm: NaN,
      midPacePpm: Infinity,
      finishPacePpm: 1e308,
      postComboHeadMovementPercent: NaN,
      keyMoments: [
        { timestampSec: -1, type: 'flurry', detail: 'bad' },
        { timestampSec: 12, type: 'flurry', detail: 'Valid 3-punch flurry' },
      ],
    });

    const summary = await adapter.generateSummary({
      telemetry: weirdEnriched,
      persona: 'default_male',
    });

    expect(summary.spokenText).not.toContain('NaN');
    expect(summary.spokenText).not.toContain('Infinity');
    expect(summary.improvements.join(' ')).not.toContain('NaN');
    expect(summary.strengths.join(' ')).not.toContain('Infinity');
  });

  it('never emits "0% ... single shots" on legacy telemetry omitting combo fields and sanitizes invalid roundDurationSeconds in scorecard', async () => {
    const adapter = new DeterministicSummaryAdapter();

    // Repro 1: Legacy telemetry with totalPunches: 90, punchEvents: [], no comboCount/singleShotRatio
    const legacy = makeTelemetry({
      totalPunches: 90,
      leftPunches: 50,
      rightPunches: 40,
      punchEvents: [],
      guardDisciplinePercent: 95,
      guardDropCount: 0,
      leftGuardDropCount: 0,
      rightGuardDropCount: 0,
      lullCount: 0,
      headMovementRating: 'high',
    });
    const legacySummary = await adapter.generateSummary({
      telemetry: legacy,
      persona: 'default_male',
    });
    expect(legacySummary.improvements.join(' ')).not.toContain('0%');
    expect(legacySummary.improvements.join(' ').toLowerCase()).not.toContain(
      'single shots',
    );
    expect(legacySummary.spokenText.toLowerCase()).not.toContain(
      '0 percent single shots',
    );

    // Explicit comboCount: 0 with singleShotRatio: 0 also never formats "0% ... single shots"
    const zeroComboSummary = await adapter.generateSummary({
      telemetry: {
        ...legacy,
        comboCount: 0,
        singleShotRatio: 0,
      },
      persona: 'default_male',
    });
    expect(zeroComboSummary.improvements.join(' ')).not.toContain('0%');

    // Repro 2: NaN, Infinity, -50, and 1e308 roundDurationSeconds sanitize cleanly in scorecard
    for (const [badDuration, expectedDuration] of [
      [NaN, 180],
      [Infinity, 180],
      [-50, 10],
      [1e308, 600],
    ] as const) {
      const sanitized = await adapter.generateSummary({
        telemetry: makeTelemetry({ roundDurationSeconds: badDuration }),
        persona: 'calm_technician',
      });
      expect(sanitized.scorecard.roundDurationSeconds).toBe(expectedDuration);
      expect(
        Number.isFinite(sanitized.scorecard.roundDurationSeconds),
      ).toBe(true);
      const parsed = JSON.parse(JSON.stringify(sanitized)) as typeof sanitized;
      expect(parsed.scorecard.roundDurationSeconds).toBe(expectedDuration);
    }
  });

  it('attributes guardDropsWhilePunching accurately without blaming idle-only hands and uses singular grammar for 1 time / 1 drop', async () => {
    const adapter = new DeterministicSummaryAdapter();

    // Repro 3a: 3 idle left drops + 1 right drop while punching -> must NOT blame left hand or cite 3 times
    const mixedDrops = makeTelemetry({
      guardDisciplinePercent: 80,
      guardDropCount: 4,
      leftGuardDropCount: 3,
      rightGuardDropCount: 1,
      guardDropsWhilePunching: 1,
      guardDropsIdle: 3,
      dominantGuardDropSide: 'left',
      postComboHeadMovementPercent: 75,
      headMovementRating: 'high',
    });
    const mixedSummary = await adapter.generateSummary({
      telemetry: mixedDrops,
      persona: 'old_school_cornerman',
    });
    expect(mixedSummary.spokenText.toLowerCase()).not.toContain(
      'left hand dropped 3',
    );
    expect(mixedSummary.spokenText).toContain('dropped 1 time');
    expect(mixedSummary.spokenText).not.toContain('1 times');
    expect(mixedSummary.improvements[0].toLowerCase()).not.toContain(
      'left hand dropped 3',
    );
    expect(mixedSummary.improvements[0]).toContain('1 time');
    expect(mixedSummary.improvements[0]).not.toContain('1 times');

    // When keyMoments explicitly identifies right hand dropping while throwing left -> attributes right hand (1 time)
    const withMoment = await adapter.generateSummary({
      telemetry: {
        ...mixedDrops,
        keyMoments: [
          {
            timestampSec: 18,
            type: 'guard_habit',
            detail: 'Right hand dropped while throwing left (1x)',
          },
        ],
      },
      persona: 'old_school_cornerman',
    });
    expect(withMoment.spokenText.toLowerCase()).toContain(
      'right hand dropped 1 time',
    );
    expect(withMoment.improvements[0].toLowerCase()).toContain(
      'right hand dropped 1 time',
    );

    // Repro 3b: Singular grammar for 1 idle guard drop ("1 left drop.")
    const singleIdleDrop = makeTelemetry({
      guardDisciplinePercent: 84,
      guardDropCount: 1,
      leftGuardDropCount: 1,
      rightGuardDropCount: 0,
      guardDropsWhilePunching: 0,
      guardDropsIdle: 1,
      dominantGuardDropSide: 'left',
    });
    const singleIdleSummary = await adapter.generateSummary({
      telemetry: singleIdleDrop,
      persona: 'default_male',
    });
    expect(singleIdleSummary.spokenText).toContain('1 left drop.');
    expect(singleIdleSummary.spokenText).not.toContain('1 left drops');
    expect(singleIdleSummary.improvements[0]).toContain('1 time');
    expect(singleIdleSummary.improvements[0]).not.toContain('1 times');
  });

  it('sends X-Boxing-Mate-Pin header from HttpLlmSummaryAdapter and triggers onUnauthorized on 401 fallback', async () => {
    const seenHeaders: Array<Record<string, string> | undefined> = [];
    const onUnauthorized = vi.fn();
    let pin: string | null = '7777';

    const adapter = new HttpLlmSummaryAdapter({
      endpoint: '/boxingmate/api/summary',
      getAccessPin: () => pin,
      onUnauthorized,
      fetch: async (_url, init) => {
        seenHeaders.push(init?.headers);
        if (seenHeaders.length === 2) {
          return { ok: false, status: 401, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            headline: 'Sharp Round (A)',
            spokenText: 'Great work out there.',
            strengths: ['Crisp jab'],
            improvements: ['Slip after combos'],
          }),
        };
      },
    });

    const okSummary = await adapter.generateSummary({
      telemetry: makeTelemetry(),
      persona: 'default_male',
    });
    expect(okSummary.source).toBe('llm');
    expect(seenHeaders[0]?.['X-Boxing-Mate-Pin']).toBe('7777');
    expect(onUnauthorized).not.toHaveBeenCalled();

    pin = 'bad\n';
    const fallbackSummary = await adapter.generateSummary({
      telemetry: makeTelemetry(),
      persona: 'default_male',
    });
    expect(fallbackSummary.source).toBe('deterministic');
    expect(seenHeaders[1]?.['X-Boxing-Mate-Pin']).toBeUndefined();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('never leaks X-Boxing-Mate-Pin or triggers onUnauthorized for external third-party summary URLs', async () => {
    const seenHeaders: Array<Record<string, string> | undefined> = [];
    const onUnauthorized = vi.fn();
    const adapter = new HttpLlmSummaryAdapter({
      endpoint: 'https://thirdparty.example.com/summary',
      getAccessPin: () => 'SECRET-MAC-PIN-4829',
      onUnauthorized,
      fetch: async (_url, init) => {
        seenHeaders.push(init?.headers);
        return { ok: false, status: 401, json: async () => ({}) };
      },
    });

    const summary = await adapter.generateSummary({
      telemetry: makeTelemetry(),
      persona: 'default_male',
    });
    expect(summary.source).toBe('deterministic');
    expect(seenHeaders[0]?.['X-Boxing-Mate-Pin']).toBeUndefined();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
