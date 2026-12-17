import { DeterministicSummaryAdapter } from '../src/core/summary.js';
import type {
  CornermanSummary,
  FetchLike,
  SummaryRequest,
} from '../src/core/types.js';
import { VOICE_PERSONAS } from '../src/core/voice.js';
import { resolveLlmStatus, type ServerConfig } from './config.js';

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const MAX_HEADLINE_LENGTH = 240;
const MAX_SPOKEN_TEXT_LENGTH = 1500;
const MAX_BULLET_LENGTH = 400;
const MAX_STRENGTHS = 2;
const MAX_IMPROVEMENTS = 2;
const MAX_KEY_MOMENTS = 6;

export interface CreateServerSummaryGeneratorOptions {
  fetch?: FetchLike;
  deterministicAdapter?: DeterministicSummaryAdapter;
}

export type ServerSummaryGenerator = (
  request: SummaryRequest,
) => Promise<CornermanSummary>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidCleanText(value: unknown, maxLength: number): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  if (CONTROL_CHAR_RE.test(value)) {
    return false;
  }
  const trimmed = value.trim();
  return trimmed !== '' && trimmed.length <= maxLength;
}

function isValidCleanStringArray(
  value: unknown,
  maxItems: number,
): value is string[] {
  if (!Array.isArray(value) || value.length === 0) {
    return false;
  }
  return value
    .slice(0, maxItems)
    .every((item) => isValidCleanText(item, MAX_BULLET_LENGTH));
}

function stripOptionalMarkdownJsonFence(rawText: string): string {
  const trimmed = rawText.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

function extractGeminiText(payload: unknown): string | null {
  if (!isPlainRecord(payload)) {
    return null;
  }
  const candidates = payload.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }
  const firstCandidate = candidates[0];
  if (!isPlainRecord(firstCandidate) || !isPlainRecord(firstCandidate.content)) {
    return null;
  }
  const parts = firstCandidate.content.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    return null;
  }
  const firstPart = parts[0];
  if (!isPlainRecord(firstPart) || typeof firstPart.text !== 'string') {
    return null;
  }
  return firstPart.text;
}

function extractOpenAiText(payload: unknown): string | null {
  if (!isPlainRecord(payload)) {
    return null;
  }
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return null;
  }
  const firstChoice = choices[0];
  if (!isPlainRecord(firstChoice) || !isPlainRecord(firstChoice.message)) {
    return null;
  }
  const content = firstChoice.message.content;
  return typeof content === 'string' ? content : null;
}

function validateAndMergeSummary(
  parsedJson: unknown,
  request: SummaryRequest,
  baseline: CornermanSummary,
): CornermanSummary | null {
  if (!isPlainRecord(parsedJson)) {
    return null;
  }

  const getOwn = (key: string): unknown =>
    Object.prototype.hasOwnProperty.call(parsedJson, key)
      ? parsedJson[key]
      : undefined;

  const headline = getOwn('headline');
  const spokenText = getOwn('spokenText');
  const strengths = getOwn('strengths');
  const improvements = getOwn('improvements');

  if (
    !isValidCleanText(headline, MAX_HEADLINE_LENGTH) ||
    !isValidCleanText(spokenText, MAX_SPOKEN_TEXT_LENGTH) ||
    !isValidCleanStringArray(strengths, MAX_STRENGTHS) ||
    !isValidCleanStringArray(improvements, MAX_IMPROVEMENTS)
  ) {
    return null;
  }

  return {
    headline: headline.trim(),
    spokenText: spokenText.trim(),
    strengths: strengths.slice(0, MAX_STRENGTHS).map((item) => item.trim()),
    improvements: improvements
      .slice(0, MAX_IMPROVEMENTS)
      .map((item) => item.trim()),
    // Preserve authoritative telemetry metrics and grade from DeterministicSummaryAdapter.
    scorecard: baseline.scorecard,
    persona: request.persona,
    source: 'llm',
  };
}

function buildPrompts(
  request: SummaryRequest,
  baseline: CornermanSummary,
): { systemPrompt: string; userPrompt: string } {
  const personaDef = Object.prototype.hasOwnProperty.call(
    VOICE_PERSONAS,
    request.persona,
  )
    ? VOICE_PERSONAS[request.persona]
    : VOICE_PERSONAS.default_male;

  const systemPrompt = [
    'You are an experienced boxing cornerman delivering a sharp, fight-specific between-round breakdown.',
    `Adopt the "${personaDef.name}" coaching voice (${personaDef.description}).`,
    `Voice delivery style: ${personaDef.ttsInstructions}`,
    'Respond ONLY with a valid single-line JSON object matching this exact schema:',
    '{"headline": string, "spokenText": string, "strengths": string[], "improvements": string[]}',
    'Rules:',
    '- NEVER use generic filler or clichés such as "good job overall", "keep working hard", "nice effort", or "great round".',
    '- ALWAYS cite 2-3 concrete numbers, timestamps from keyMoments, or specific habits from the round (combo counts/lengths, single-shot ratio, which hand dropped while punching, late-round fatigue drops, 3-phase opening/mid/finish PPM, post-combo head exit %, and footwork stance/balance when footworkRating is not "untracked").',
    '- When footworkAndStance.footworkRating is "untracked", NEVER invent footwork criticism (feet were out of frame); when tracked, reference crossedFeetCount, flatFootedCount, stanceBalancePercent, or detectedStance accurately.',
    '- Name the exact boxing counter risk when diagnosing a defensive flaw (for example, dropping the right hand on the jab exposes the chin to a counter left hook).',
    '- Prescribe 1 crisp, drillable next-round adjustment in the persona authentic voice.',
    '- Reference ONLY exact numbers provided without inventing unrecorded punches or stats.',
    '- Keep feedback ultra-concise and scannable at a 3-second glance between rounds.',
    '- headline: <= 8 words, crisp and concrete.',
    '- strengths: 1 to 2 ultra-short data-backed bullets (<= 12 words each).',
    '- improvements: 1 to 2 specific, drillable next-round fixes (<= 14 words each).',
    '- spokenText: <= 28 words (1 to 2 short sentences, zero newlines or control characters).',
    '- Do not include markdown, emojis, or control characters.',
  ].join('\n');

  const { telemetry } = request;
  const userPayload = {
    persona: request.persona,
    scorecard: baseline.scorecard,
    rhythmAndCombos: {
      comboCount: telemetry.comboCount ?? 0,
      longestCombo: telemetry.longestCombo ?? 0,
      avgComboLength: telemetry.avgComboLength ?? 0,
      singleShotRatio: telemetry.singleShotRatio ?? 0,
    },
    paceCurve: {
      earlyHalfPpm: telemetry.earlyHalfPpm,
      lateHalfPpm: telemetry.lateHalfPpm,
      openingPacePpm: telemetry.openingPacePpm ?? 0,
      midPacePpm: telemetry.midPacePpm ?? 0,
      finishPacePpm: telemetry.finishPacePpm ?? 0,
      longestLullSeconds: telemetry.longestLullSeconds,
    },
    defenseAndHeadMovement: {
      leftGuardDropCount: telemetry.leftGuardDropCount,
      rightGuardDropCount: telemetry.rightGuardDropCount,
      guardDropsWhilePunching: telemetry.guardDropsWhilePunching ?? 0,
      guardDropsIdle: telemetry.guardDropsIdle ?? 0,
      dominantGuardDropSide: telemetry.dominantGuardDropSide ?? 'none',
      lateRoundGuardDrops: telemetry.lateRoundGuardDrops ?? 0,
      headMovementVariance: telemetry.headMovementVariance,
      postComboHeadMovementPercent: telemetry.postComboHeadMovementPercent ?? 0,
    },
    footworkAndStance:
      baseline.scorecard.footworkRating !== 'untracked'
        ? {
            footworkRating: baseline.scorecard.footworkRating,
            footworkTrackedPercent: telemetry.footworkTrackedPercent ?? 100,
            stanceBalancePercent: baseline.scorecard.stanceBalancePercent,
            crossedFeetCount: telemetry.crossedFeetCount ?? 0,
            flatFootedCount: telemetry.flatFootedCount ?? 0,
            detectedStance: baseline.scorecard.detectedStance,
          }
        : {
            footworkRating: 'untracked',
            footworkTrackedPercent: 0,
            stanceBalancePercent: 100,
            crossedFeetCount: 0,
            flatFootedCount: 0,
            detectedStance: 'unknown',
          },
    keyMoments: Array.isArray(telemetry.keyMoments)
      ? telemetry.keyMoments
          .filter(
            (m) =>
              baseline.scorecard.footworkRating !== 'untracked' ||
              m?.type !== 'footwork',
          )
          .slice(0, MAX_KEY_MOMENTS)
      : [],
  };

  return {
    systemPrompt,
    userPrompt: JSON.stringify(userPayload),
  };
}

async function callWithTimeout<T>(
  timeoutMs: number,
  run: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      controller?.abort();
      reject(new Error(`LLM request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  const workPromise = run(controller?.signal);
  // Prevent unhandled rejection if timeout settles the race first and workPromise rejects later.
  workPromise.catch(() => {});

  try {
    return await Promise.race([workPromise, timeoutPromise]);
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

export function createServerSummaryGenerator(
  config: ServerConfig,
  options?: CreateServerSummaryGeneratorOptions,
): ServerSummaryGenerator {
  const deterministicAdapter =
    options?.deterministicAdapter ?? new DeterministicSummaryAdapter();
  const fetchFn: FetchLike | undefined =
    options?.fetch ??
    (typeof globalThis.fetch === 'function'
      ? (globalThis.fetch.bind(globalThis) as unknown as FetchLike)
      : undefined);

  return async function generateServerSummary(
    request: SummaryRequest,
  ): Promise<CornermanSummary> {
    const baseline = await deterministicAdapter.generateSummary(request);
    const status = resolveLlmStatus(config);

    if (!status.configured || status.provider === 'none' || !fetchFn) {
      return baseline;
    }

    const { systemPrompt, userPrompt } = buildPrompts(request, baseline);

    try {
      const rawModelText = await callWithTimeout(
        config.llmTimeoutMs,
        async (signal) => {
          if (status.provider === 'gemini') {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`;
            const response = await fetchFn(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': config.geminiApiKey,
              },
              body: JSON.stringify({
                systemInstruction: {
                  parts: [{ text: systemPrompt }],
                },
                contents: [
                  {
                    role: 'user',
                    parts: [{ text: userPrompt }],
                  },
                ],
                generationConfig: {
                  temperature: 0.4,
                  maxOutputTokens: 450,
                  responseMimeType: 'application/json',
                },
              }),
              signal,
            });

            if (!response.ok) {
              return null;
            }
            const data = await response.json();
            return extractGeminiText(data);
          }

          const response = await fetchFn(
            'https://api.openai.com/v1/chat/completions',
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${config.openaiApiKey}`,
              },
              body: JSON.stringify({
                model: config.openaiModel,
                temperature: 0.4,
                max_tokens: 450,
                response_format: { type: 'json_object' },
                messages: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: userPrompt },
                ],
              }),
              signal,
            },
          );

          if (!response.ok) {
            return null;
          }
          const data = await response.json();
          return extractOpenAiText(data);
        },
      );

      if (!rawModelText) {
        return baseline;
      }

      const parsedJson: unknown = JSON.parse(
        stripOptionalMarkdownJsonFence(rawModelText),
      );
      return validateAndMergeSummary(parsedJson, request, baseline) ?? baseline;
    } catch {
      return baseline;
    }
  };
}
