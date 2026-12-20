// @vitest-environment node
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxingAnalyzer } from '../../src/core/analyzer.js';
import type {
  CornermanSummary,
  FetchLike,
  RoundTelemetry,
} from '../../src/core/types.js';
import {
  VOICE_PERSONAS,
} from '../../src/core/voice.js';
import {
  createBoxingMateServer,
  stripServerBasePath,
} from '../app.js';
import {
  CANONICAL_PORT,
  DEFAULT_BASE_PATH,
  DEV_API_PORT,
  loadEnvFile,
  loadServerConfig,
  normalizeServerBasePath,
  parseDotEnv,
  resolveLlmStatus,
  resolveTtsStatus,
} from '../config.js';
import {
  MAX_CACHE_BYTES,
  MAX_CACHE_ENTRIES,
  MAX_TTS_AUDIO_BYTES,
  MAX_TTS_CACHE_TEXT_LENGTH,
  TtsAudioCache,
  synthesizeServerSpeech,
  validateAudioContentType,
  type TtsFetchLike,
} from '../tts.js';

function makeTelemetry(overrides: Partial<RoundTelemetry> = {}): RoundTelemetry {
  return {
    roundDurationSeconds: 180,
    elapsedSeconds: 180,
    totalPunches: 90,
    leftPunches: 50,
    rightPunches: 40,
    punchEvents: [],
    punchesPerMinute: 30,
    earlyHalfPpm: 34,
    lateHalfPpm: 26,
    paceDropOffPercent: 23.5,
    guardDisciplinePercent: 86,
    guardDropCount: 2,
    leftGuardDropCount: 1,
    rightGuardDropCount: 1,
    guardDropEvents: [],
    lullCount: 1,
    longestLullSeconds: 5.5,
    headMovementVariance: 0.008,
    headMovementRating: 'moderate',
    cuesDelivered: [],
    ...overrides,
  };
}

function sendRawHttpRequest(options: {
  host: string;
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: options.host,
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

describe('server/config (.env & ServerConfig)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('parses .env entries, ignores comments/blank lines/unsafe keys, and strips quotes', () => {
    const parsed = parseDotEnv(`
      # Full-line comment
      
      GEMINI_API_KEY="AIza-double-quoted"
      OPENAI_API_KEY='sk-single-quoted'
      export LLM_PROVIDER=gemini # inline comment
      EMPTY_VAL=""
      UNQUOTED=hello_world
      __proto__=polluted
      constructor=bad
      INVALID-KEY=skip
    `);

    expect(parsed).toEqual({
      GEMINI_API_KEY: 'AIza-double-quoted',
      OPENAI_API_KEY: 'sk-single-quoted',
      LLM_PROVIDER: 'gemini',
      EMPTY_VAL: '',
      UNQUOTED: 'hello_world',
    });
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(
      false,
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('does not overwrite existing env vars and selects port 5852 or 5853 for BOXING_MATE_API_DEV=1', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-env-'));
    tempDirs.push(tempDir);
    const envPath = path.join(tempDir, '.env');
    await fs.writeFile(
      envPath,
      [
        'GEMINI_API_KEY="from-dotenv"',
        'OPENAI_API_KEY="openai-from-dotenv"',
        'LLM_TIMEOUT_MS=5000',
      ].join('\n'),
      'utf8',
    );

    const targetEnv: Record<string, string | undefined> = {
      GEMINI_API_KEY: 'from-process-env',
    };
    loadEnvFile(envPath, targetEnv);
    expect(targetEnv.GEMINI_API_KEY).toBe('from-process-env');
    expect(targetEnv.OPENAI_API_KEY).toBe('openai-from-dotenv');

    const prodConfig = loadServerConfig({
      cwd: tempDir,
      envPath,
      env: { GEMINI_API_KEY: 'override-key' },
    });
    expect(prodConfig.host).toBe('127.0.0.1');
    expect(prodConfig.port).toBe(CANONICAL_PORT);
    expect(prodConfig.geminiApiKey).toBe('override-key');
    expect(prodConfig.openaiApiKey).toBe('openai-from-dotenv');
    expect(prodConfig.llmTimeoutMs).toBe(5000);
    expect(prodConfig.geminiModel).toBe('gemini-2.5-flash');
    expect(prodConfig.openaiModel).toBe('gpt-4o-mini');

    const devConfig = loadServerConfig({
      cwd: tempDir,
      loadDotEnv: false,
      env: { BOXING_MATE_API_DEV: '1', PORT: '0' },
    });
    expect(devConfig.port).toBe(DEV_API_PORT);

    const portZeroProdConfig = loadServerConfig({
      cwd: tempDir,
      loadDotEnv: false,
      env: { PORT: '0', BOXING_MATE_PORT: '0', LLM_TIMEOUT_MS: '3000000000' },
    });
    expect(portZeroProdConfig.port).toBe(CANONICAL_PORT);
    expect(portZeroProdConfig.llmTimeoutMs).toBe(2_147_483_647);

    const bomAndTabParsed = parseDotEnv(
      '\uFEFFHOST=0.0.0.0\nexport\tGEMINI_API_KEY="tab-key"\n',
    );
    expect(bomAndTabParsed).toEqual({
      HOST: '0.0.0.0',
      GEMINI_API_KEY: 'tab-key',
    });

    expect(
      resolveLlmStatus({
        ...prodConfig,
        geminiApiKey: '   ',
        openaiApiKey: 'bad\r\nkey',
      }),
    ).toEqual({
      configured: false,
      provider: 'none',
    });

    expect(resolveLlmStatus(prodConfig)).toEqual({
      configured: true,
      provider: 'gemini',
    });
    expect(
      resolveLlmStatus({
        ...prodConfig,
        geminiApiKey: '',
        openaiApiKey: 'sk-123',
      }),
    ).toEqual({
      configured: true,
      provider: 'openai',
    });
    expect(
      resolveLlmStatus({
        ...prodConfig,
        llmProvider: 'none',
      }),
    ).toEqual({
      configured: false,
      provider: 'none',
    });

    // TTS config precedence (local > elevenlabs > openai > none) & sanitization
    const ttsLocalConfig = loadServerConfig({
      cwd: tempDir,
      loadDotEnv: false,
      env: {
        LOCAL_TTS_URL: 'http://127.0.0.1:8880/v1/audio/speech',
        ELEVENLABS_API_KEY: 'el-key',
        OPENAI_API_KEY: 'sk-key',
        ELEVENLABS_VOICE_ID: '../bad-traversal',
        ELEVENLABS_VOICE_ID_OLD_SCHOOL_CORNERMAN: 'custom_cornerman_voice',
        TTS_TIMEOUT_MS: '3000000000',
      },
    });
    expect(resolveTtsStatus(ttsLocalConfig)).toEqual({
      configured: true,
      provider: 'local',
    });
    expect(ttsLocalConfig.elevenLabsVoiceId).toBe('');
    expect(ttsLocalConfig.elevenLabsPersonaVoices.old_school_cornerman).toBe(
      'custom_cornerman_voice',
    );
    expect(ttsLocalConfig.ttsTimeoutMs).toBe(2_147_483_647);

    const ttsElevenLabsConfig = loadServerConfig({
      cwd: tempDir,
      loadDotEnv: false,
      env: {
        LOCAL_TTS_URL: 'http://user:pass@127.0.0.1:8880/v1/audio/speech',
        ELEVENLABS_API_KEY: 'el-key',
        OPENAI_API_KEY: 'sk-key',
      },
    });
    expect(ttsElevenLabsConfig.localTtsUrl).toBe('');
    expect(resolveTtsStatus(ttsElevenLabsConfig)).toEqual({
      configured: true,
      provider: 'elevenlabs',
    });

    const ttsOpenAiConfig = loadServerConfig({
      cwd: tempDir,
      loadDotEnv: false,
      env: {
        OPENAI_API_KEY: 'sk-key',
      },
    });
    expect(resolveTtsStatus(ttsOpenAiConfig)).toEqual({
      configured: true,
      provider: 'openai',
    });
    expect(
      resolveTtsStatus({ ...ttsOpenAiConfig, ttsProvider: 'none' }),
    ).toEqual({
      configured: false,
      provider: 'none',
    });
  });

  it('supports HOST=0.0.0.0 binding and lets runtime env override .env HOST=127.0.0.1', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-docker-env-'));
    tempDirs.push(tempDir);
    const envPath = path.join(tempDir, '.env');
    await fs.writeFile(
      envPath,
      [
        'HOST=127.0.0.1',
        'PORT=5852',
        'LOCAL_TTS_URL=http://host.docker.internal:8880/v1/audio/speech',
      ].join('\n'),
      'utf8',
    );

    const nativeConfig = loadServerConfig({
      cwd: tempDir,
      envPath,
      env: {},
    });
    expect(nativeConfig.host).toBe('127.0.0.1');
    expect(nativeConfig.port).toBe(5852);

    const dockerConfig = loadServerConfig({
      cwd: tempDir,
      envPath,
      env: { HOST: '0.0.0.0', PORT: '5852' },
    });
    expect(dockerConfig.host).toBe('0.0.0.0');
    expect(dockerConfig.port).toBe(5852);
    expect(dockerConfig.localTtsUrl).toBe(
      'http://host.docker.internal:8880/v1/audio/speech',
    );
    expect(resolveTtsStatus(dockerConfig)).toEqual({
      configured: true,
      provider: 'local',
    });

    const devApiDockerConfig = loadServerConfig({
      cwd: tempDir,
      envPath,
      env: { HOST: '0.0.0.0', BOXING_MATE_API_DEV: '1', PORT: '5853' },
    });
    expect(devApiDockerConfig.host).toBe('0.0.0.0');
    expect(devApiDockerConfig.port).toBe(5853);
  });

  it('normalizes and validates BASE_PATH (default /boxingmate, "/" -> "", rejects control chars / .. / //)', () => {
    expect(DEFAULT_BASE_PATH).toBe('/boxingmate');
    expect(normalizeServerBasePath(undefined)).toBe('/boxingmate');
    expect(normalizeServerBasePath('')).toBe('/boxingmate');
    expect(normalizeServerBasePath('   ')).toBe('/boxingmate');
    expect(normalizeServerBasePath('/')).toBe('');
    expect(normalizeServerBasePath('/boxingmate')).toBe('/boxingmate');
    expect(normalizeServerBasePath('/boxingmate/')).toBe('/boxingmate');
    expect(normalizeServerBasePath('boxingmate')).toBe('/boxingmate');
    expect(normalizeServerBasePath('boxingmate/')).toBe('/boxingmate');
    expect(normalizeServerBasePath('/apps/boxingmate/')).toBe('/apps/boxingmate');
    expect(normalizeServerBasePath('/boxing_mate-v1.0/')).toBe(
      '/boxing_mate-v1.0',
    );

    for (const unsafe of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'http://evil.com/boxingmate',
      'https://evil.com/boxingmate',
      'https:evil',
      '//evil.example.com',
      '///',
      '/boxingmate//',
      '../secret',
      '/boxingmate/..',
      '/boxingmate/.',
      '/boxingmate/../secret',
      '/boxingmate/%2e%2e',
      '/boxingmate/..%2fsecret',
      '/boxingmate/foo%20bar',
      '/boxingmate/./sub',
      '/boxingmate\\evil',
      '/boxingmate\u0000',
      '/boxingmate\n',
      '/boxing mate',
      '/boxingmate?x=1',
      '/boxingmate#frag',
      '/boxingmate/bad$seg',
    ]) {
      expect(normalizeServerBasePath(unsafe)).toBe('/boxingmate');
    }

    const defaultCfg = loadServerConfig({ loadDotEnv: false, env: {} });
    expect(defaultCfg.basePath).toBe('/boxingmate');

    const rootCfg = loadServerConfig({
      loadDotEnv: false,
      env: { BASE_PATH: '/' },
    });
    expect(rootCfg.basePath).toBe('');

    const customCfg = loadServerConfig({
      loadDotEnv: false,
      env: { BASE_PATH: 'custom-gym/' },
    });
    expect(customCfg.basePath).toBe('/custom-gym');

    const rejectedCfg = loadServerConfig({
      loadDotEnv: false,
      env: { BASE_PATH: '/boxingmate/../etc' },
    });
    expect(rejectedCfg.basePath).toBe('/boxingmate');
  });
});

describe('Boxing Mate HTTP Server (real socket tests)', () => {
  const activeServers: http.Server[] = [];
  const tempDirs: string[] = [];

  async function startServer(
    options: Parameters<typeof createBoxingMateServer>[0],
  ): Promise<{ server: http.Server; baseUrl: string; host: string; port: number }> {
    const server = createBoxingMateServer({
      ...options,
      config: {
        host: '127.0.0.1',
        port: 0,
        ...options?.config,
      },
    });
    activeServers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return {
      server,
      host: '127.0.0.1',
      port: addr.port,
      baseUrl: `http://127.0.0.1:${addr.port}`,
    };
  }

  afterEach(async () => {
    for (const server of activeServers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('serves /api/health without exposing API keys and enforces 405 on unsupported methods', async () => {
    const { baseUrl, port } = await startServer({
      config: {
        llmProvider: 'auto',
        geminiApiKey: 'AIzaSuperSecretKeyNeverLeak',
        openaiApiKey: 'sk-OpenAiSecretNeverLeak',
        ttsProvider: 'auto',
        localTtsUrl: 'http://127.0.0.1:8880/v1/audio/speech',
        localTtsApiKey: 'local-secret-never-leak',
        elevenLabsApiKey: 'el-secret-never-leak',
      },
    });

    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).not.toContain('AIzaSuperSecretKeyNeverLeak');
    expect(bodyText).not.toContain('sk-OpenAiSecretNeverLeak');
    expect(bodyText).not.toContain('local-secret-never-leak');
    expect(bodyText).not.toContain('el-secret-never-leak');
    expect(bodyText).not.toContain('8880');

    expect(JSON.parse(bodyText)).toEqual({
      ok: true,
      port,
      basePath: '/boxingmate',
      llm: { configured: true, provider: 'gemini' },
      tts: { configured: true, provider: 'local' },
      pinRequired: false,
      voiceCloning: { configured: false, provider: 'none' },
    });

    const postHealth = await fetch(`${baseUrl}/api/health`, { method: 'POST' });
    expect(postHealth.status).toBe(405);
    expect(postHealth.headers.get('allow')).toBe('GET, HEAD');

    const unknownApi = await fetch(`${baseUrl}/api/unknown-route`);
    expect(unknownApi.status).toBe(404);
  });

  it('handles POST /api/summary via Gemini Flash with x-goog-api-key header and authoritative scorecard', async () => {
    const calls: Array<{ url: string; headers?: Record<string, string>; body?: string }> =
      [];
    const fakeFetch: FetchLike = async (url, init) => {
      calls.push({ url, headers: init?.headers, body: init?.body });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      headline: 'Sharp Tempo & Tight Guard',
                      spokenText:
                        'Strong round with 90 punches and 86 percent guard discipline. Keep slipping after your right cross to finish stronger next round.',
                      strengths: ['Consistent 30 PPM pace', 'Tight chin guard'],
                      improvements: ['Slip off the center line after combos'],
                      scorecard: { totalPunches: 9999, grade: 'F' },
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const { baseUrl } = await startServer({
      config: {
        llmProvider: 'gemini',
        geminiApiKey: 'gemini-secret-header-only',
        geminiModel: 'gemini-2.5-flash',
      },
      fetch: fakeFetch,
    });

    const telemetry = makeTelemetry({
      roundDurationSeconds: 45,
      comboCount: 4,
      longestCombo: 3,
      singleShotRatio: 0.25,
      avgComboLength: 2.5,
      guardDropsWhilePunching: 2,
      guardDropsIdle: 0,
      dominantGuardDropSide: 'right',
      lateRoundGuardDrops: 1,
      openingPacePpm: 36,
      midPacePpm: 28,
      finishPacePpm: 40,
      postComboHeadMovementPercent: 75,
      footworkRating: 'active',
      footworkTrackedPercent: 95,
      stanceBalancePercent: 88,
      crossedFeetCount: 1,
      flatFootedCount: 0,
      detectedStance: 'orthodox',
      keyMoments: [
        { timestampSec: 12.5, type: 'flurry', detail: '3-punch flurry (2L/1R)' },
        { timestampSec: 22, type: 'footwork', detail: 'Feet crossed (1x, 0.6s)' },
        { timestampSec: 34, type: 'guard_habit', detail: 'Right hand dropped while throwing left (2x)' },
      ],
    });
    const res = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telemetry, persona: 'old_school_cornerman' }),
    });

    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect(calls[0].url).not.toContain('key=');
    expect(calls[0].url).not.toContain('gemini-secret-header-only');
    expect(calls[0].headers?.['x-goog-api-key']).toBe(
      'gemini-secret-header-only',
    );

    const sentPayload = JSON.parse(calls[0].body ?? '{}') as {
      systemInstruction?: { parts?: Array<{ text?: string }> };
      contents?: Array<{ parts?: Array<{ text?: string }> }>;
    };
    const systemText = sentPayload.systemInstruction?.parts?.[0]?.text ?? '';
    expect(systemText).toContain('NEVER use generic filler or clichés');
    expect(systemText).toContain('keyMoments');
    expect(systemText).toContain('counter risk');
    expect(systemText).toContain('footworkRating');
    expect(systemText).toContain('headline: <= 8 words');
    expect(systemText).toContain('<= 12 words each');
    expect(systemText).toContain('<= 14 words each');
    expect(systemText).toContain('spokenText: <= 28 words');

    const userText = sentPayload.contents?.[0]?.parts?.[0]?.text ?? '{}';
    const parsedUserPayload = JSON.parse(userText) as Record<string, unknown>;
    expect(parsedUserPayload.rhythmAndCombos).toEqual({
      comboCount: 4,
      longestCombo: 3,
      avgComboLength: 2.5,
      singleShotRatio: 0.25,
    });
    expect(parsedUserPayload.footworkAndStance).toEqual({
      footworkRating: 'active',
      footworkTrackedPercent: 95,
      stanceBalancePercent: 88,
      crossedFeetCount: 1,
      flatFootedCount: 0,
      detectedStance: 'orthodox',
    });
    expect(parsedUserPayload.keyMoments).toHaveLength(3);

    const summary = (await res.json()) as CornermanSummary;
    expect(summary.source).toBe('llm');
    expect(summary.persona).toBe('old_school_cornerman');
    expect(summary.headline).toBe('Sharp Tempo & Tight Guard');
    // Scorecard remains authoritatively derived from telemetry
    expect(summary.scorecard.roundDurationSeconds).toBe(45);
    expect(summary.scorecard.totalPunches).toBe(90);
    expect(summary.scorecard.leftPunches).toBe(50);
    expect(summary.scorecard.rightPunches).toBe(40);
    expect(summary.scorecard.footworkRating).toBe('active');
    expect(summary.scorecard.stanceBalancePercent).toBe(88);
    expect(summary.scorecard.detectedStance).toBe('orthodox');
    expect(summary.scorecard.grade).not.toBe('F');
  });

  it('handles POST /api/summary via OpenAI chat completions with Bearer auth', async () => {
    const calls: Array<{ url: string; headers?: Record<string, string>; body?: string }> =
      [];
    const fakeFetch: FetchLike = async (url, init) => {
      calls.push({ url, headers: init?.headers, body: init?.body });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content:
                  '```json\n' +
                  JSON.stringify({
                    headline: 'Composed Technical Work',
                    spokenText:
                      'Clean three minute round totaling 90 punches with 86 percent guard discipline. Add subtle head movement after exiting the pocket.',
                    strengths: ['Balanced left-right output'],
                    improvements: ['Add exit slips after combinations'],
                  }) +
                  '\n```',
              },
            },
          ],
        }),
      };
    };

    const { baseUrl } = await startServer({
      config: {
        llmProvider: 'openai',
        openaiApiKey: 'sk-openai-test-key',
        openaiModel: 'gpt-4o-mini',
      },
      fetch: fakeFetch,
    });

    const res = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        telemetry: makeTelemetry(),
        persona: 'calm_technician',
      }),
    });

    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect(calls[0].headers?.Authorization).toBe('Bearer sk-openai-test-key');

    const summary = (await res.json()) as CornermanSummary;
    expect(summary.source).toBe('llm');
    expect(summary.persona).toBe('calm_technician');
    expect(summary.headline).toBe('Composed Technical Work');
    expect(summary.scorecard.totalPunches).toBe(90);
  });

  it('falls back cleanly to DeterministicSummaryAdapter when unconfigured, timed out, non-2xx, or malformed/unsafe', async () => {
    const telemetry = makeTelemetry();

    // 1. Unconfigured
    const unconfigured = await startServer({
      config: { llmProvider: 'none' },
    });
    const res1 = await fetch(`${unconfigured.baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telemetry, persona: 'default_male' }),
    });
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as CornermanSummary;
    expect(body1.source).toBe('deterministic');
    expect(body1.scorecard.totalPunches).toBe(90);

    // 2. Timeout with AbortController signal triggered
    let aborted = false;
    const timedOut = await startServer({
      config: {
        llmProvider: 'gemini',
        geminiApiKey: 'test-key',
        llmTimeoutMs: 40,
      },
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('Aborted'));
          });
        }),
    });
    const res2 = await fetch(`${timedOut.baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telemetry, persona: 'default_female' }),
    });
    expect(res2.status).toBe(200);
    expect(aborted).toBe(true);
    expect(((await res2.json()) as CornermanSummary).source).toBe(
      'deterministic',
    );

    // 3. Non-2xx response
    const upstream500 = await startServer({
      config: {
        llmProvider: 'gemini',
        geminiApiKey: 'test-key',
      },
      fetch: async () => ({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Upstream down' }),
      }),
    });
    const res3 = await fetch(`${upstream500.baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telemetry, persona: 'default_male' }),
    });
    expect(res3.status).toBe(200);
    expect(((await res3.json()) as CornermanSummary).source).toBe(
      'deterministic',
    );

    // 4. Control characters / malformed LLM output -> rejected -> deterministic fallback
    const badOutput = await startServer({
      config: {
        llmProvider: 'gemini',
        geminiApiKey: 'test-key',
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      headline: 'Bad\u0000Control\x1b[31m',
                      spokenText: 'Valid text',
                      strengths: ['Fast hands'],
                      improvements: ['Keep chin tucked'],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      }),
    });
    const res4 = await fetch(`${badOutput.baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telemetry, persona: 'default_male' }),
    });
    expect(res4.status).toBe(200);
    expect(((await res4.json()) as CornermanSummary).source).toBe(
      'deterministic',
    );

    // 5. Over-length LLM output -> rejected -> deterministic fallback
    const tooLong = await startServer({
      config: {
        llmProvider: 'openai',
        openaiApiKey: 'test-key',
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  headline: 'H'.repeat(300),
                  spokenText: 'Keep hands high.',
                  strengths: ['Active'],
                  improvements: ['Head movement'],
                }),
              },
            },
          ],
        }),
      }),
    });
    const res5 = await fetch(`${tooLong.baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telemetry, persona: 'default_male' }),
    });
    expect(res5.status).toBe(200);
    expect(((await res5.json()) as CornermanSummary).source).toBe(
      'deterministic',
    );
  });

  it('rejects oversized bodies (413), invalid JSON/schema (400), and wrong methods (405) on /api/summary', async () => {
    const { baseUrl, host, port } = await startServer({
      config: { llmProvider: 'none' },
    });

    // Oversized > 64KB
    const oversized = JSON.stringify({
      persona: 'default_male',
      telemetry: makeTelemetry(),
      pad: 'x'.repeat(66 * 1024),
    });
    const res413 = await sendRawHttpRequest({
      host,
      port,
      method: 'POST',
      path: '/api/summary',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    });
    expect(res413.statusCode).toBe(413);

    // Invalid JSON
    const resBadJson = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    expect(resBadJson.status).toBe(400);

    // Invalid persona
    const resBadPersona = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'unknown_coach',
        telemetry: makeTelemetry(),
      }),
    });
    expect(resBadPersona.status).toBe(400);

    // Valid custom roundDurationSeconds in integer 10..600 -> 200
    for (const validDuration of [10, 45, 600]) {
      const resValidDuration = await fetch(`${baseUrl}/api/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: 'default_male',
          telemetry: { ...makeTelemetry(), roundDurationSeconds: validDuration },
        }),
      });
      expect(resValidDuration.status).toBe(200);
    }

    // Invalid roundDurationSeconds (out of 10..600 or non-integer) -> 400
    for (const badDuration of [9, 601, 180.5, -60, '60', null]) {
      const resBadDuration = await fetch(`${baseUrl}/api/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: 'default_male',
          telemetry: { ...makeTelemetry(), roundDurationSeconds: badDuration },
        }),
      });
      expect(resBadDuration.status).toBe(400);
    }

    // Invalid numeric telemetry field
    const resBadMetric = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: { ...makeTelemetry(), totalPunches: -5 },
      }),
    });
    expect(resBadMetric.status).toBe(400);

    // Oversized 1.5MB chunked stream via fetch (ReadableStream without Content-Length) -> 413 without ECONNRESET
    const stream15Mb = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new TextEncoder().encode('a'.repeat(32_768));
        for (let i = 0; i < 48; i += 1) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    const fetch15MbRes = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: stream15Mb,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    expect(fetch15MbRes.status).toBe(413);

    // Oversized 1.5MB chunked http.request -> 413 without ECONNRESET
    const chunkedHttpRes = await new Promise<{ statusCode: number }>(
      (resolve, reject) => {
        const req = http.request(
          {
            host,
            port,
            method: 'POST',
            path: '/api/summary',
            headers: {
              'Content-Type': 'application/json',
              'Transfer-Encoding': 'chunked',
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve({ statusCode: res.statusCode ?? 0 }));
          },
        );
        req.on('error', (err: NodeJS.ErrnoException) => {
          // If server already responded 413 and closed after client read headers, ignore EPIPE on write if response resolved
          reject(err);
        });
        const chunk = 'b'.repeat(32_768);
        for (let i = 0; i < 48; i += 1) {
          req.write(chunk);
        }
        req.end();
      },
    );
    expect(chunkedHttpRes.statusCode).toBe(413);

    // Out-of-range numeric telemetry (1e308, > 86400s, > 100k counts, > 100% guard, > 1000 paceDropOff) -> 400
    for (const badTelemetry of [
      { ...makeTelemetry(), elapsedSeconds: 1e308 },
      { ...makeTelemetry(), elapsedSeconds: 90_000 },
      { ...makeTelemetry(), totalPunches: 100_001 },
      { ...makeTelemetry(), punchesPerMinute: 10_001 },
      { ...makeTelemetry(), guardDisciplinePercent: 105 },
      { ...makeTelemetry(), paceDropOffPercent: 1001 },
      { ...makeTelemetry(), paceDropOffPercent: -1001 },
      { ...makeTelemetry(), headMovementVariance: 1001 },
    ]) {
      const resRange = await fetch(`${baseUrl}/api/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: 'default_male',
          telemetry: badTelemetry,
        }),
      });
      expect(resRange.status).toBe(400);
    }

    // Invalid elements in punchEvents, guardDropEvents, cuesDelivered -> 400
    for (const badEventsTelemetry of [
      { ...makeTelemetry(), punchEvents: ['evil', null, { side: 'bad' }] },
      {
        ...makeTelemetry(),
        punchEvents: [{ timestampMs: -1, side: 'left' }],
      },
      {
        ...makeTelemetry(),
        guardDropEvents: [{ timestampMs: 100, side: 'left', durationMs: -5 }],
      },
      {
        ...makeTelemetry(),
        guardDropEvents: [{ timestampMs: 100, side: 'chest', durationMs: 500 }],
      },
      {
        ...makeTelemetry(),
        cuesDelivered: [{ id: '', category: 'guard', priority: 'high', text: 'Up', timestampMs: 10 }],
      },
      {
        ...makeTelemetry(),
        cuesDelivered: [{ id: 'c1', category: 'invalid', priority: 'high', text: 'Up', timestampMs: 10 }],
      },
    ]) {
      const resBadEvents = await fetch(`${baseUrl}/api/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: 'default_male',
          telemetry: badEventsTelemetry,
        }),
      });
      expect(resBadEvents.status).toBe(400);
    }

    // Valid event arrays and enriched optional telemetry + keyMoments -> 200
    const validWithEvents = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: {
          ...makeTelemetry(),
          roundDurationSeconds: 90,
          paceDropOffPercent: -15,
          punchEvents: [{ timestampMs: 1000, side: 'left', peakVelocity: 2.5 }],
          guardDropEvents: [{ timestampMs: 2500, side: 'both', durationMs: 600 }],
          cuesDelivered: [
            {
              id: 'cue-1',
              category: 'guard',
              priority: 'high',
              text: 'Hands up!',
              timestampMs: 2500,
              issueKey: 'left_guard_drop',
              bypassGlobalCooldown: false,
            },
            {
              id: 'cue-2',
              category: 'footwork',
              priority: 'high',
              text: 'Do not cross your feet!',
              timestampMs: 3200,
              issueKey: 'crossed_feet',
            },
          ],
          comboCount: 3,
          longestCombo: 4,
          singleShotRatio: 0.25,
          avgComboLength: 3,
          guardDropsWhilePunching: 1,
          guardDropsIdle: 1,
          dominantGuardDropSide: 'both',
          lateRoundGuardDrops: 1,
          openingPacePpm: 30,
          midPacePpm: 28,
          finishPacePpm: 36,
          postComboHeadMovementPercent: 65,
          footworkRating: 'sharp',
          footworkTrackedPercent: 98.5,
          stanceBalancePercent: 94.2,
          crossedFeetCount: 1,
          flatFootedCount: 0,
          detectedStance: 'southpaw',
          keyMoments: [
            {
              timestampSec: 10.5,
              type: 'flurry',
              detail: '4-punch flurry (2L/2R)',
            },
            {
              timestampSec: 18,
              type: 'footwork',
              detail: 'Feet crossed (1x, 0.5s)',
            },
            {
              timestampSec: 60,
              type: 'strong_finish',
              detail: 'Strong final third at 36 PPM',
            },
          ],
        },
      }),
    });
    expect(validWithEvents.status).toBe(200);
    const validWithEventsBody = (await validWithEvents.json()) as CornermanSummary;
    expect(validWithEventsBody.scorecard.footworkRating).toBe('sharp');
    expect(validWithEventsBody.scorecard.stanceBalancePercent).toBe(94.2);
    expect(validWithEventsBody.scorecard.detectedStance).toBe('southpaw');

    // Invalid / out-of-range enriched telemetry fields and malformed keyMoments -> 400
    for (const badEnriched of [
      { ...makeTelemetry(), comboCount: -1 },
      { ...makeTelemetry(), singleShotRatio: 1.2 },
      { ...makeTelemetry(), singleShotRatio: -0.1 },
      { ...makeTelemetry(), postComboHeadMovementPercent: 105 },
      { ...makeTelemetry(), openingPacePpm: 10_001 },
      { ...makeTelemetry(), guardDropsWhilePunching: 100_001 },
      { ...makeTelemetry(), dominantGuardDropSide: 'center' },
      { ...makeTelemetry(), footworkRating: 'elite' },
      { ...makeTelemetry(), detectedStance: 'square' },
      { ...makeTelemetry(), footworkTrackedPercent: 101 },
      { ...makeTelemetry(), footworkTrackedPercent: -1 },
      { ...makeTelemetry(), stanceBalancePercent: 105 },
      { ...makeTelemetry(), crossedFeetCount: -1 },
      { ...makeTelemetry(), crossedFeetCount: 100_001 },
      { ...makeTelemetry(), flatFootedCount: 100_001 },
      { ...makeTelemetry(), keyMoments: 'not-an-array' },
      {
        ...makeTelemetry(),
        keyMoments: [{ timestampSec: -1, type: 'flurry', detail: 'bad' }],
      },
      {
        ...makeTelemetry(),
        keyMoments: [{ timestampSec: 5, type: 'invalid_type', detail: 'bad' }],
      },
      {
        ...makeTelemetry(),
        keyMoments: [{ timestampSec: 5, type: 'flurry', detail: '   ' }],
      },
      {
        ...makeTelemetry(),
        keyMoments: [{ timestampSec: 5, type: 'flurry', detail: 'bad\u0000' }],
      },
      {
        ...makeTelemetry(),
        keyMoments: Array.from({ length: 7 }, (_, i) => ({
          timestampSec: i + 1,
          type: 'flurry',
          detail: `Flurry ${i + 1}`,
        })),
      },
    ]) {
      const resBadEnriched = await fetch(`${baseUrl}/api/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: 'default_male',
          telemetry: badEnriched,
        }),
      });
      expect(resBadEnriched.status).toBe(400);
    }

    // Exactly 6 keyMoments passes validation (matches core 6-moment cap)
    const resSixMoments = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: {
          ...makeTelemetry(),
          keyMoments: Array.from({ length: 6 }, (_, i) => ({
            timestampSec: i + 1,
            type: 'flurry',
            detail: `Flurry ${i + 1}`,
          })),
        },
      }),
    });
    expect(resSixMoments.status).toBe(200);

    // Real ultra-short BoxingAnalyzer telemetry (16ms round with 1 punch) is accepted with 200
    const shortAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 10 });
    const makeShortLandmarks = (extended: boolean) => {
      const lms = Array.from({ length: 33 }, () => ({
        x: 0.5,
        y: 0.4,
        z: 0,
        visibility: 1,
      }));
      lms[0] = { x: 0.5, y: 0.28, z: -0.05, visibility: 1 };
      lms[11] = { x: 0.625, y: 0.4, z: 0, visibility: 1 };
      lms[12] = { x: 0.375, y: 0.4, z: 0, visibility: 1 };
      lms[13] = extended
        ? { x: 0.78, y: 0.36, z: -0.08, visibility: 1 }
        : { x: 0.64, y: 0.51, z: -0.04, visibility: 1 };
      lms[14] = { x: 0.36, y: 0.51, z: -0.04, visibility: 1 };
      lms[15] = extended
        ? { x: 0.94, y: 0.32, z: -0.15, visibility: 1 }
        : { x: 0.56, y: 0.32, z: -0.09, visibility: 1 };
      lms[16] = { x: 0.44, y: 0.32, z: -0.09, visibility: 1 };
      return lms;
    };
    shortAnalyzer.processFrame({ timestampMs: 0, landmarks: makeShortLandmarks(false) });
    shortAnalyzer.processFrame({ timestampMs: 16, landmarks: makeShortLandmarks(true) });
    const shortRes = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: shortAnalyzer.getTelemetry(16),
      }),
    });
    expect(shortRes.status).toBe(200);

    // Real full-body BoxingAnalyzer telemetry with footwork cues & keyMoments is accepted with 200
    const footAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 30 });
    for (let i = 0; i < 6; i += 1) {
      const t = i * 200;
      const lms = makeShortLandmarks(false);
      lms[23] = { x: 0.59, y: 0.68, z: 0, visibility: 1 };
      lms[24] = { x: 0.41, y: 0.68, z: 0, visibility: 1 };
      lms[27] = { x: i >= 2 ? 0.45 : 0.61, y: 0.94, z: -0.09, visibility: 1 };
      lms[28] = { x: i >= 2 ? 0.55 : 0.39, y: 0.94, z: 0.08, visibility: 1 };
      const cues = footAnalyzer.processFrame({ timestampMs: t, landmarks: lms });
      for (const c of cues) {
        footAnalyzer.recordCueDelivered(c);
      }
    }
    const footTelemetry = footAnalyzer.getTelemetry(1000);
    expect(footTelemetry.crossedFeetCount).toBe(1);
    expect(footTelemetry.detectedStance).toBe('orthodox');
    const footRes = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: footTelemetry,
      }),
    });
    expect(footRes.status).toBe(200);
    const footSummary = (await footRes.json()) as CornermanSummary;
    expect(footSummary.scorecard.detectedStance).toBe('orthodox');
    expect(footSummary.scorecard.stanceBalancePercent).toBeLessThan(100);

    // Contradictory untracked telemetry sent to /api/summary never leaks dirty footwork metrics into LLM prompt or scorecard
    const llmPromptBodies: string[] = [];
    const untrackedGuardServer = await startServer({
      config: {
        llmProvider: 'openai',
        openaiApiKey: 'sk-test-untracked',
      },
      fetch: async (_url, init) => {
        llmPromptBodies.push(init?.body ?? '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    headline: 'Solid Upper-Body Work',
                    spokenText: 'Clean three minute round totaling 90 punches with tight guard.',
                    strengths: ['Consistent jab'],
                    improvements: ['Add head slips'],
                  }),
                },
              },
            ],
          }),
        };
      },
    });
    const dirtyUntrackedRes = await fetch(`${untrackedGuardServer.baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: {
          ...makeTelemetry(),
          footworkRating: 'untracked',
          footworkTrackedPercent: 2,
          stanceBalancePercent: 0,
          crossedFeetCount: 1,
          flatFootedCount: 1,
          detectedStance: 'orthodox',
          keyMoments: [{ timestampSec: 19.6, type: 'footwork', detail: 'Feet crossed (1x)' }],
        },
      }),
    });
    expect(dirtyUntrackedRes.status).toBe(200);
    const dirtyUntrackedSummary = (await dirtyUntrackedRes.json()) as CornermanSummary;
    expect(dirtyUntrackedSummary.scorecard.footworkRating).toBe('untracked');
    expect(dirtyUntrackedSummary.scorecard.stanceBalancePercent).toBe(100);
    expect(dirtyUntrackedSummary.scorecard.detectedStance).toBe('unknown');

    const sentOpenAiReq = JSON.parse(llmPromptBodies[0] ?? '{}') as {
      messages?: Array<{ role?: string; content?: string }>;
    };
    const sentUserPrompt = JSON.parse(
      sentOpenAiReq.messages?.[1]?.content ?? '{}',
    ) as {
      footworkAndStance?: Record<string, unknown>;
      keyMoments?: Array<{ type?: string }>;
    };
    expect(sentUserPrompt.footworkAndStance).toEqual({
      footworkRating: 'untracked',
      footworkTrackedPercent: 0,
      stanceBalancePercent: 100,
      crossedFeetCount: 0,
      flatFootedCount: 0,
      detectedStance: 'unknown',
    });
    expect(sentUserPrompt.keyMoments).toEqual([]);

    // Unsupported method
    const res405 = await fetch(`${baseUrl}/api/summary`, { method: 'GET' });
    expect(res405.status).toBe(405);
    expect(res405.headers.get('allow')).toBe('POST');
  });

  it('serves static dist/ assets with proper MIME types, SPA fallback, and blocks path traversal and symlink escapes', async () => {
    const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-static-'));
    tempDirs.push(sandboxDir);

    const distDir = path.join(sandboxDir, 'dist');
    const outsideSecret = path.join(sandboxDir, 'secret.txt');
    await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });
    await fs.writeFile(outsideSecret, 'TOP_SECRET_DATA', 'utf8');
    await fs.writeFile(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body>Boxing Mate SPA</body></html>',
      'utf8',
    );
    await fs.writeFile(
      path.join(distDir, 'assets', 'main.js'),
      'console.log("ok");',
      'utf8',
    );
    await fs.writeFile(
      path.join(distDir, 'assets', 'style.css'),
      'body { color: #fff; }',
      'utf8',
    );
    await fs.writeFile(
      path.join(distDir, 'icon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      'utf8',
    );
    await fs.writeFile(
      path.join(distDir, 'manifest.webmanifest'),
      '{"name":"Boxing Mate"}',
      'utf8',
    );
    await fs.writeFile(path.join(distDir, 'model.wasm'), 'wasm', 'utf8');
    await fs.symlink(outsideSecret, path.join(distDir, 'escape-link.txt'));

    const { baseUrl, host, port } = await startServer({
      config: { distDir, llmProvider: 'none' },
    });

    // Root index.html
    const indexRes = await fetch(`${baseUrl}/`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('content-type')).toContain('text/html');
    expect(indexRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await indexRes.text()).toContain('Boxing Mate SPA');

    // MIME types
    const jsRes = await fetch(`${baseUrl}/assets/main.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('application/javascript');

    const headJsRes = await fetch(`${baseUrl}/assets/main.js`, {
      method: 'HEAD',
    });
    expect(headJsRes.status).toBe(200);
    expect(headJsRes.headers.get('content-type')).toContain(
      'application/javascript',
    );
    expect(await headJsRes.text()).toBe('');

    const cssRes = await fetch(`${baseUrl}/assets/style.css`);
    expect(cssRes.headers.get('content-type')).toContain('text/css');

    const svgRes = await fetch(`${baseUrl}/icon.svg`);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    expect(manifestRes.headers.get('content-type')).toContain(
      'application/manifest+json',
    );

    const wasmRes = await fetch(`${baseUrl}/model.wasm`);
    expect(wasmRes.headers.get('content-type')).toContain('application/wasm');

    // SPA fallback for client navigation routes
    const spaRes = await fetch(`${baseUrl}/session/round-1`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('content-type')).toContain('text/html');
    expect(await spaRes.text()).toContain('Boxing Mate SPA');

    // Missing asset with extension returns 404 (not SPA HTML)
    const missingAssetRes = await fetch(`${baseUrl}/assets/missing.js`);
    expect(missingAssetRes.status).toBe(404);

    // Unsupported method on static route returns 405
    const postStatic = await fetch(`${baseUrl}/`, { method: 'POST' });
    expect(postStatic.status).toBe(405);

    // Path traversal & NUL bytes & symlink escape blocked (using raw HTTP paths)
    const dotDotRaw = await sendRawHttpRequest({
      host,
      port,
      method: 'GET',
      path: '/../secret.txt',
    });
    expect(dotDotRaw.statusCode).toBe(403);
    expect(dotDotRaw.body).not.toContain('TOP_SECRET_DATA');

    const encodedTraversal = await sendRawHttpRequest({
      host,
      port,
      method: 'GET',
      path: '/%2e%2e/secret.txt',
    });
    expect(encodedTraversal.statusCode).toBe(403);
    expect(encodedTraversal.body).not.toContain('TOP_SECRET_DATA');

    const encodedSlashTraversal = await sendRawHttpRequest({
      host,
      port,
      method: 'GET',
      path: '/%2e%2e%2fsecret.txt',
    });
    expect(encodedSlashTraversal.statusCode).toBe(403);
    expect(encodedSlashTraversal.body).not.toContain('TOP_SECRET_DATA');

    const nulByte = await sendRawHttpRequest({
      host,
      port,
      method: 'GET',
      path: '/index.html%00.js',
    });
    expect(nulByte.statusCode).toBe(400);

    const symlinkEscape = await fetch(`${baseUrl}/escape-link.txt`);
    expect(symlinkEscape.status).toBe(403);
    expect(await symlinkEscape.text()).not.toContain('TOP_SECRET_DATA');

    // Protocol-relative // URLs and non-origin paths -> 400 Bad Request
    for (const badPath of [
      '//api/health',
      '//assets/main.js',
      '//evil.com/assets/main.js',
      'http://evil.com/api/health',
    ]) {
      const protocolRelative = await sendRawHttpRequest({
        host,
        port,
        method: 'GET',
        path: badPath,
      });
      expect(protocolRelative.statusCode).toBe(400);
    }
  });

  it('serves both /boxingmate/* prefixed routes and Tailscale-stripped /* routes without redirect loops, blocks partial prefixes, and preserves security checks under prefix', async () => {
    expect(stripServerBasePath('/boxingmate', '/boxingmate')).toBe('/');
    expect(stripServerBasePath('/boxingmate/', '/boxingmate')).toBe('/');
    expect(
      stripServerBasePath('/boxingmate/api/health', '/boxingmate'),
    ).toBe('/api/health');
    expect(
      stripServerBasePath('/boxingmate-other/api/health', '/boxingmate'),
    ).toBe('/boxingmate-other/api/health');
    expect(stripServerBasePath('/api/health', '')).toBe('/api/health');

    const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-prefix-'));
    tempDirs.push(sandboxDir);

    const distDir = path.join(sandboxDir, 'dist');
    const outsideSecret = path.join(sandboxDir, 'secret.txt');
    await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });
    await fs.writeFile(outsideSecret, 'TOP_SECRET_DATA', 'utf8');
    await fs.writeFile(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body>Boxing Mate Prefixed SPA</body></html>',
      'utf8',
    );
    await fs.writeFile(
      path.join(distDir, 'assets', 'main.js'),
      'console.log("prefixed ok");',
      'utf8',
    );
    await fs.writeFile(
      path.join(distDir, 'icon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      'utf8',
    );
    await fs.writeFile(
      path.join(distDir, 'manifest.webmanifest'),
      '{"name":"Boxing Mate","start_url":"/boxingmate/"}',
      'utf8',
    );
    await fs.symlink(outsideSecret, path.join(distDir, 'escape-link.txt'));

    const sampleBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01]);
    const { baseUrl, host, port } = await startServer({
      config: {
        distDir,
        basePath: '/boxingmate',
        llmProvider: 'none',
        ttsProvider: 'openai',
        openaiApiKey: 'sk-prefix-test',
      },
      ttsFetch: async () => ({
        ok: true,
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
        arrayBuffer: async () => sampleBytes.buffer.slice(0),
      }),
    });

    // 1. Tailscale-stripped routes (e.g. `tailscale funnel --bg --set-path /boxingmate 5852`) NEVER redirect
    const strippedRoot = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    expect(strippedRoot.status).toBe(200);
    expect(strippedRoot.headers.get('location')).toBeNull();
    expect(await strippedRoot.text()).toContain('Boxing Mate Prefixed SPA');

    const strippedHealth = await fetch(`${baseUrl}/api/health`);
    expect(strippedHealth.status).toBe(200);
    expect(await strippedHealth.json()).toEqual({
      ok: true,
      port,
      basePath: '/boxingmate',
      llm: { configured: false, provider: 'none' },
      tts: { configured: true, provider: 'openai' },
      pinRequired: false,
      voiceCloning: { configured: false, provider: 'none' },
    });

    const strippedSummary = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: makeTelemetry(),
      }),
    });
    expect(strippedSummary.status).toBe(200);

    const strippedTts = await fetch(`${baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Guard tight!', persona: 'default_male' }),
    });
    expect(strippedTts.status).toBe(200);

    const strippedAsset = await fetch(`${baseUrl}/assets/main.js`);
    expect(strippedAsset.status).toBe(200);
    expect(strippedAsset.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    );

    // 2. Direct /boxingmate/* prefixed routes
    const prefixedNoSlash = await fetch(`${baseUrl}/boxingmate`, {
      redirect: 'manual',
    });
    expect(prefixedNoSlash.status).toBe(200);
    expect(prefixedNoSlash.headers.get('location')).toBeNull();
    expect(await prefixedNoSlash.text()).toContain('Boxing Mate Prefixed SPA');

    const prefixedSlash = await fetch(`${baseUrl}/boxingmate/`, {
      redirect: 'manual',
    });
    expect(prefixedSlash.status).toBe(200);
    expect(await prefixedSlash.text()).toContain('Boxing Mate Prefixed SPA');

    const prefixedHealth = await fetch(`${baseUrl}/boxingmate/api/health`);
    expect(prefixedHealth.status).toBe(200);
    expect(await prefixedHealth.json()).toEqual({
      ok: true,
      port,
      basePath: '/boxingmate',
      llm: { configured: false, provider: 'none' },
      tts: { configured: true, provider: 'openai' },
      pinRequired: false,
      voiceCloning: { configured: false, provider: 'none' },
    });

    const prefixedSummary = await fetch(`${baseUrl}/boxingmate/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'old_school_cornerman',
        telemetry: makeTelemetry(),
      }),
    });
    expect(prefixedSummary.status).toBe(200);
    expect(((await prefixedSummary.json()) as CornermanSummary).source).toBe(
      'deterministic',
    );

    const prefixedTts = await fetch(`${baseUrl}/boxingmate/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Snap that jab!', persona: 'default_male' }),
    });
    expect(prefixedTts.status).toBe(200);
    expect(Buffer.from(await prefixedTts.arrayBuffer())).toEqual(
      Buffer.from(sampleBytes),
    );

    const prefixedAsset = await fetch(`${baseUrl}/boxingmate/assets/main.js`);
    expect(prefixedAsset.status).toBe(200);
    expect(prefixedAsset.headers.get('content-type')).toContain(
      'application/javascript',
    );
    expect(prefixedAsset.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(await prefixedAsset.text()).toContain('prefixed ok');

    const prefixedManifest = await fetch(
      `${baseUrl}/boxingmate/manifest.webmanifest`,
    );
    expect(prefixedManifest.status).toBe(200);
    expect(prefixedManifest.headers.get('content-type')).toContain(
      'application/manifest+json',
    );

    const prefixedIcon = await fetch(`${baseUrl}/boxingmate/icon.svg`);
    expect(prefixedIcon.status).toBe(200);
    expect(prefixedIcon.headers.get('content-type')).toContain('image/svg+xml');

    const prefixedSpa = await fetch(`${baseUrl}/boxingmate/session/round-2`);
    expect(prefixedSpa.status).toBe(200);
    expect(await prefixedSpa.text()).toContain('Boxing Mate Prefixed SPA');

    expect((await fetch(`${baseUrl}/boxingmate/assets/missing.js`)).status).toBe(
      404,
    );
    expect((await fetch(`${baseUrl}/boxingmate/api/unknown`)).status).toBe(404);
    expect(
      (await fetch(`${baseUrl}/boxingmate/`, { method: 'POST' })).status,
    ).toBe(405);
    expect(
      (await fetch(`${baseUrl}/boxingmate/api/health`, { method: 'POST' }))
        .status,
    ).toBe(405);
    expect(
      (await fetch(`${baseUrl}/boxingmate/api/summary`, { method: 'GET' }))
        .status,
    ).toBe(405);

    // 3. Partial segment prefix MUST NOT match /boxingmate
    const partialApiHealth = await fetch(
      `${baseUrl}/boxingmate-other/api/health`,
    );
    expect(partialApiHealth.headers.get('content-type')).not.toContain(
      'application/json',
    );
    expect(await partialApiHealth.text()).toContain('Boxing Mate Prefixed SPA');

    const partialAsset = await fetch(
      `${baseUrl}/boxingmate-other/assets/main.js`,
    );
    expect(partialAsset.status).toBe(404);

    const partialSummary = await fetch(
      `${baseUrl}/boxingmate-evil/api/summary`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: 'default_male',
          telemetry: makeTelemetry(),
        }),
      },
    );
    expect(partialSummary.status).toBe(405);

    // 4. Path traversal, NUL bytes, protocol-relative //, and symlink escapes blocked under prefix
    for (const traversalPath of [
      '/boxingmate/../secret.txt',
      '/boxingmate/%2e%2e/secret.txt',
      '/boxingmate/%2e%2e%2fsecret.txt',
      '/boxingmate/..%2fsecret.txt',
      '/boxingmate/..',
      '/boxingmate/../api/health',
      '/boxingmate/%2e%2e/api/health',
      '/boxingmate/escape-link.txt',
    ]) {
      const resTraversal = await sendRawHttpRequest({
        host,
        port,
        method: 'GET',
        path: traversalPath,
      });
      expect(resTraversal.statusCode).toBe(403);
      expect(resTraversal.body).not.toContain('TOP_SECRET_DATA');
    }

    for (const badReqPath of [
      '/boxingmate/%00',
      '/boxingmate/index.html%00.js',
      '/boxingmate//evil.com/assets/main.js',
      '/boxingmate//api/health',
    ]) {
      const resBad = await sendRawHttpRequest({
        host,
        port,
        method: 'GET',
        path: badReqPath,
      });
      expect(resBad.statusCode).toBe(400);
    }

    // 5. Explicit root basePath: '' disables prefix stripping
    const rootServer = await startServer({
      config: { distDir, basePath: '', llmProvider: 'none', ttsProvider: 'none' },
    });
    const rootHealth = await fetch(`${rootServer.baseUrl}/api/health`);
    expect(rootHealth.status).toBe(200);
    expect(await rootHealth.json()).toEqual({
      ok: true,
      port: rootServer.port,
      basePath: '',
      llm: { configured: false, provider: 'none' },
      tts: { configured: false, provider: 'none' },
      pinRequired: false,
      voiceCloning: { configured: false, provider: 'none' },
    });
    const nonPrefixedHealth = await fetch(
      `${rootServer.baseUrl}/boxingmate/api/health`,
    );
    expect(nonPrefixedHealth.headers.get('content-type')).not.toContain(
      'application/json',
    );
  });

  it('synthesizes speech via ElevenLabs, OpenAI, and Local TTS on POST /api/tts', async () => {
    const sampleBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01]);
    const sampleMp3 = Buffer.from(sampleBytes);

    // 1. ElevenLabs
    const elCalls: Array<{ url: string; headers?: Record<string, string>; body?: string }> =
      [];
    const elFetch: TtsFetchLike = async (url, init) => {
      elCalls.push({ url, headers: init?.headers, body: init?.body });
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'audio/mpeg; charset=binary' },
        arrayBuffer: async () => sampleBytes.buffer.slice(0),
      };
    };
    const elServer = await startServer({
      config: {
        ttsProvider: 'elevenlabs',
        elevenLabsApiKey: 'el-secret-key',
        elevenLabsModelId: 'eleven_flash_v2_5',
        elevenLabsPersonaVoices: { old_school_cornerman: 'VoiceCornerman99' },
      },
      ttsFetch: elFetch,
    });
    const elRes = await fetch(`${elServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Hands up, kid!',
        persona: 'old_school_cornerman',
      }),
    });
    expect(elRes.status).toBe(200);
    expect(elRes.headers.get('content-type')).toBe('audio/mpeg');
    expect(elRes.headers.get('cache-control')).toBe('no-store');
    expect(Buffer.from(await elRes.arrayBuffer())).toEqual(sampleMp3);
    expect(elCalls[0].url).toBe(
      'https://api.elevenlabs.io/v1/text-to-speech/VoiceCornerman99',
    );
    expect(elCalls[0].headers?.['xi-api-key']).toBe('el-secret-key');
    expect(JSON.parse(elCalls[0].body ?? '{}')).toEqual({
      text: 'Hands up, kid!',
      model_id: 'eleven_flash_v2_5',
      voice_settings: {
        stability: VOICE_PERSONAS.old_school_cornerman.elevenLabsSettings.stability,
        similarity_boost:
          VOICE_PERSONAS.old_school_cornerman.elevenLabsSettings.similarityBoost,
        style: VOICE_PERSONAS.old_school_cornerman.elevenLabsSettings.style,
        use_speaker_boost:
          VOICE_PERSONAS.old_school_cornerman.elevenLabsSettings.useSpeakerBoost,
      },
    });
    expect(elRes.headers.get('x-tts-cache')).toBe('MISS');

    // 2. OpenAI TTS (expressive default voices + gpt-4o-mini-tts style instructions)
    const oaiCalls: Array<{ url: string; headers?: Record<string, string>; body?: string }> =
      [];
    const oaiFetch: TtsFetchLike = async (url, init) => {
      oaiCalls.push({ url, headers: init?.headers, body: init?.body });
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
        arrayBuffer: async () => sampleBytes.buffer.slice(0),
      };
    };
    const oaiServer = await startServer({
      config: {
        ttsProvider: 'openai',
        openaiApiKey: 'sk-openai-tts-key',
        openaiTtsModel: 'gpt-4o-mini-tts',
      },
      ttsFetch: oaiFetch,
    });
    const oaiRes = await fetch(`${oaiServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Crisp jab-cross.',
        persona: 'default_female',
      }),
    });
    expect(oaiRes.status).toBe(200);
    expect(oaiCalls[0].url).toBe('https://api.openai.com/v1/audio/speech');
    expect(oaiCalls[0].headers?.Authorization).toBe('Bearer sk-openai-tts-key');
    expect(JSON.parse(oaiCalls[0].body ?? '{}')).toEqual({
      model: 'gpt-4o-mini-tts',
      input: 'Crisp jab-cross.',
      voice: 'coral',
      response_format: 'mp3',
      instructions: VOICE_PERSONAS.default_female.ttsInstructions,
    });

    // Verify all 7 expressive OpenAI persona voices and instructions
    const expectedVoices = [
      ['default_male', 'ash'],
      ['old_school_cornerman', 'onyx'],
      ['calm_technician', 'sage'],
      ['drill_sergeant', 'fable'],
      ['zen_counterpuncher', 'ballad'],
      ['custom', 'alloy'],
    ] as const;
    for (const [persona, expectedVoice] of expectedVoices) {
      const r = await fetch(`${oaiServer.baseUrl}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `Cue for ${persona}`, persona }),
      });
      expect(r.status).toBe(200);
      const sent = JSON.parse(
        oaiCalls[oaiCalls.length - 1].body ?? '{}',
      ) as Record<string, unknown>;
      expect(sent.voice).toBe(expectedVoice);
      expect(sent.instructions).toBe(VOICE_PERSONAS[persona].ttsInstructions);
    }

    // Legacy tts-1 model omits instructions field
    const legacyModelCalls: string[] = [];
    const legacyOaiServer = await startServer({
      config: {
        ttsProvider: 'openai',
        openaiApiKey: 'sk-openai-legacy',
        openaiTtsModel: 'tts-1',
      },
      ttsFetch: async (_url, init) => {
        legacyModelCalls.push(init?.body ?? '{}');
        return {
          ok: true,
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
          arrayBuffer: async () => sampleBytes.buffer.slice(0),
        };
      },
    });
    const legacyRes = await fetch(`${legacyOaiServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Legacy check', persona: 'drill_sergeant' }),
    });
    expect(legacyRes.status).toBe(200);
    expect(
      JSON.parse(legacyModelCalls[0] ?? '{}').instructions,
    ).toBeUndefined();

    // 3. Local Mac mini TTS
    const localCalls: Array<{ url: string; headers?: Record<string, string>; body?: string }> =
      [];
    const localFetch: TtsFetchLike = async (url, init) => {
      localCalls.push({ url, headers: init?.headers, body: init?.body });
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'audio/wav' },
        arrayBuffer: async () => sampleBytes.buffer.slice(0),
      };
    };
    const localServer = await startServer({
      config: {
        ttsProvider: 'local',
        localTtsUrl: 'http://127.0.0.1:8880/v1/audio/speech',
        localTtsApiKey: 'local-token',
        localTtsModel: 'kokoro',
      },
      ttsFetch: localFetch,
    });
    const localRes = await fetch(`${localServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Keep moving off the line.',
        persona: 'calm_technician',
      }),
    });
    expect(localRes.status).toBe(200);
    expect(localRes.headers.get('content-type')).toBe('audio/wav');
    expect(localCalls[0].url).toBe('http://127.0.0.1:8880/v1/audio/speech');
    expect(localCalls[0].headers?.Authorization).toBe('Bearer local-token');
    expect(JSON.parse(localCalls[0].body ?? '{}')).toEqual({
      model: 'kokoro',
      input: 'Keep moving off the line.',
      voice: 'sage',
      persona: 'calm_technician',
      response_format: 'mp3',
    });
  });

  it('caches short TTS cues (<=160 chars) with HIT/MISS/BYPASS headers and enforces bounded LRU entry & byte caps', async () => {
    let upstreamCount = 0;
    const cachedServer = await startServer({
      config: {
        ttsProvider: 'elevenlabs',
        elevenLabsApiKey: 'el-cache-key',
      },
      ttsFetch: async (_url, init) => {
        upstreamCount += 1;
        const body = JSON.parse(init?.body ?? '{}') as { text?: string };
        const buf = Buffer.from(`audio:${upstreamCount}:${body.text ?? ''}`);
        return {
          ok: true,
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
          arrayBuffer: async () =>
            buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        };
      },
    });

    // 1. Short cue (<=160 chars) -> MISS then HIT without second upstream call
    const shortCue = 'Lead hand high! Protect that chin, champ!';
    const rMiss = await fetch(`${cachedServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: shortCue, persona: 'default_male' }),
    });
    expect(rMiss.status).toBe(200);
    expect(rMiss.headers.get('x-tts-cache')).toBe('MISS');
    const firstBytes = Buffer.from(await rMiss.arrayBuffer());
    expect(upstreamCount).toBe(1);

    const rHit = await fetch(`${cachedServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: shortCue, persona: 'default_male' }),
    });
    expect(rHit.status).toBe(200);
    expect(rHit.headers.get('x-tts-cache')).toBe('HIT');
    expect(Buffer.from(await rHit.arrayBuffer())).toEqual(firstBytes);
    expect(upstreamCount).toBe(1);

    // Different persona misses independently
    const rDiffPersona = await fetch(`${cachedServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: shortCue, persona: 'drill_sergeant' }),
    });
    expect(rDiffPersona.status).toBe(200);
    expect(rDiffPersona.headers.get('x-tts-cache')).toBe('MISS');
    expect(upstreamCount).toBe(2);

    // 2. Long summary (>160 chars) -> BYPASS every time (never cached)
    const longSummary = 'a'.repeat(MAX_TTS_CACHE_TEXT_LENGTH + 1);
    const rBypass1 = await fetch(`${cachedServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: longSummary, persona: 'default_male' }),
    });
    expect(rBypass1.status).toBe(200);
    expect(rBypass1.headers.get('x-tts-cache')).toBe('BYPASS');
    expect(upstreamCount).toBe(3);

    const rBypass2 = await fetch(`${cachedServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: longSummary, persona: 'default_male' }),
    });
    expect(rBypass2.status).toBe(200);
    expect(rBypass2.headers.get('x-tts-cache')).toBe('BYPASS');
    expect(upstreamCount).toBe(4);

    // 3. Direct TtsAudioCache LRU eviction by entry count and total bytes
    expect(MAX_CACHE_ENTRIES).toBe(128);
    expect(MAX_CACHE_BYTES).toBe(16 * 1024 * 1024);

    const smallEntryCache = new TtsAudioCache({ maxEntries: 2, maxBytes: 100 });
    smallEntryCache.set('k1', {
      audio: Buffer.alloc(10, 1),
      contentType: 'audio/mpeg',
      provider: 'openai',
    });
    smallEntryCache.set('k2', {
      audio: Buffer.alloc(10, 2),
      contentType: 'audio/mpeg',
      provider: 'openai',
    });
    // Access k1 -> k2 becomes least-recently-used
    expect(smallEntryCache.get('k1')).toBeDefined();
    smallEntryCache.set('k3', {
      audio: Buffer.alloc(10, 3),
      contentType: 'audio/mpeg',
      provider: 'openai',
    });
    expect(smallEntryCache.size).toBe(2);
    expect(smallEntryCache.get('k1')).toBeDefined();
    expect(smallEntryCache.get('k2')).toBeUndefined();
    expect(smallEntryCache.get('k3')).toBeDefined();

    // Byte-cap eviction
    const byteCache = new TtsAudioCache({ maxEntries: 10, maxBytes: 25 });
    byteCache.set('b1', {
      audio: Buffer.alloc(15),
      contentType: 'audio/mpeg',
      provider: 'local',
    });
    byteCache.set('b2', {
      audio: Buffer.alloc(15),
      contentType: 'audio/mpeg',
      provider: 'local',
    });
    expect(byteCache.size).toBe(1);
    expect(byteCache.bytesUsed).toBe(15);
    expect(byteCache.get('b1')).toBeUndefined();
    expect(byteCache.get('b2')).toBeDefined();
  });

  it('validates /api/tts inputs, enforces 503/413/400/405/502/504, and caps upstream audio size', async () => {
    // 1. Unconfigured -> 503
    const unconfigured = await startServer({ config: { ttsProvider: 'none' } });
    const res503 = await fetch(`${unconfigured.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Keep hands high', persona: 'default_male' }),
    });
    expect(res503.status).toBe(503);

    // 2. Method not allowed -> 405
    const res405 = await fetch(`${unconfigured.baseUrl}/api/tts`, {
      method: 'GET',
    });
    expect(res405.status).toBe(405);
    expect(res405.headers.get('allow')).toBe('POST');

    // 3. Invalid JSON / empty / control chars / >1200 chars / invalid persona -> 400
    const badJson = await fetch(`${unconfigured.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad',
    });
    expect(badJson.status).toBe(400);

    for (const badBody of [
      { text: '   ', persona: 'default_male' },
      { text: 'Hello\u0000World', persona: 'default_male' },
      { text: 'Hello\nWorld', persona: 'default_male' },
      { text: 'a'.repeat(1201), persona: 'default_male' },
      { text: 'Valid text', persona: 'unknown_persona' },
    ]) {
      const badRes = await fetch(`${unconfigured.baseUrl}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(badBody),
      });
      expect(badRes.status).toBe(400);
    }

    // 4. Oversized > 16KB chunked request -> 413 without ECONNRESET
    const hugeStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new TextEncoder().encode('z'.repeat(8192));
        for (let i = 0; i < 4; i += 1) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    const res413 = await fetch(`${unconfigured.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeStream,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    expect(res413.status).toBe(413);

    // 5. Upstream timeout -> 504 with AbortController triggered
    let aborted = false;
    const timeoutServer = await startServer({
      config: {
        ttsProvider: 'openai',
        openaiApiKey: 'sk-secret-timeout',
        ttsTimeoutMs: 40,
      },
      ttsFetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('Aborted'));
          });
        }),
    });
    const res504 = await fetch(`${timeoutServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Timeout test', persona: 'default_male' }),
    });
    expect(res504.status).toBe(504);
    expect(aborted).toBe(true);
    expect(await res504.text()).not.toContain('sk-secret-timeout');

    // 6. Upstream non-audio Content-Type, non-2xx, and >5MB audio -> 502 without leaking secrets
    const badContentTypeServer = await startServer({
      config: { ttsProvider: 'openai', openaiApiKey: 'sk-do-not-leak' },
      ttsFetch: async () => ({
        ok: true,
        status: 200,
        headers: { 'content-type': 'text/html' },
        arrayBuffer: async () => new ArrayBuffer(10),
      }),
    });
    const resBadMime = await fetch(`${badContentTypeServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Test', persona: 'default_male' }),
    });
    expect(resBadMime.status).toBe(502);
    expect(await resBadMime.text()).not.toContain('sk-do-not-leak');

    const oversizedAudioServer = await startServer({
      config: { ttsProvider: 'openai', openaiApiKey: 'sk-secret' },
      ttsFetch: async () => ({
        ok: true,
        status: 200,
        headers: {
          'content-type': 'audio/mpeg',
          'content-length': String(MAX_TTS_AUDIO_BYTES + 1),
        },
        arrayBuffer: async () => new ArrayBuffer(10),
      }),
    });
    const resOversizedAudio = await fetch(
      `${oversizedAudioServer.baseUrl}/api/tts`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Test', persona: 'default_male' }),
      },
    );
    expect(resOversizedAudio.status).toBe(502);

    // Streaming >5MB audio without Content-Length header -> 502
    const oversizedStreamServer = await startServer({
      config: { ttsProvider: 'openai', openaiApiKey: 'sk-secret' },
      ttsFetch: async () => ({
        ok: true,
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            const chunk = new Uint8Array(1024 * 1024);
            for (let i = 0; i < 6; i += 1) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        }),
      }),
    });
    const resOversizedStream = await fetch(
      `${oversizedStreamServer.baseUrl}/api/tts`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Test', persona: 'default_male' }),
      },
    );
    expect(resOversizedStream.status).toBe(502);

    // Regression tests for tainted/malformed audio Content-Type headers
    expect(validateAudioContentType('audio/mpeg; charset=binary')).toBe(
      'audio/mpeg',
    );
    expect(validateAudioContentType('application/octet-stream')).toBe(
      'application/octet-stream',
    );
    for (const badMime of [
      'audio/mpeg\r\nSet-Cookie: x=1',
      'audio/',
      'audio/mpeg, text/html',
      'audio/svg+xml',
      'audio/mp3; charset=utf-8\nEvil: 1',
    ]) {
      expect(validateAudioContentType(badMime)).toBeNull();
      await expect(
        synthesizeServerSpeech(
          { text: 'Test', persona: 'default_male' },
          loadServerConfig({
            loadDotEnv: false,
            env: { TTS_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' },
          }),
          async () => ({
            ok: true,
            status: 200,
            headers: { 'content-type': badMime },
            arrayBuffer: async () => new ArrayBuffer(8),
          }),
        ),
      ).rejects.toThrow(/non-audio/i);

      let currentMime = badMime;
      const badMimeServer = await startServer({
        config: { ttsProvider: 'openai', openaiApiKey: 'sk-test' },
        ttsFetch: async () => ({
          ok: true,
          status: 200,
          headers: { 'content-type': currentMime },
          arrayBuffer: async () => new ArrayBuffer(8),
        }),
      });
      const resBad = await fetch(`${badMimeServer.baseUrl}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Test', persona: 'default_male' }),
      });
      expect(resBad.status).toBe(502);
    }
  });

  it('binds to 0.0.0.0 for container networking and serves /api/health over loopback', async () => {
    const server = createBoxingMateServer({
      config: {
        host: '0.0.0.0',
        port: 0,
        llmProvider: 'none',
        ttsProvider: 'none',
      },
    });
    activeServers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '0.0.0.0', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    expect(addr.address).toBe('0.0.0.0');

    const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      port: addr.port,
      basePath: '/boxingmate',
      llm: { configured: false, provider: 'none' },
      tts: { configured: false, provider: 'none' },
      pinRequired: false,
      voiceCloning: { configured: false, provider: 'none' },
    });
  });
});

describe('Docker Compose, Dockerfile, .dockerignore, and Vite env invariants', () => {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..',
  );

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  function extractComposeServiceBlock(
    composeContent: string,
    serviceName: string,
  ): string {
    const lines = composeContent.split(/\r?\n/);
    const startIdx = lines.findIndex((line) => line === `  ${serviceName}:`);
    expect(startIdx).toBeGreaterThan(-1);

    const blockLines: string[] = [];
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^[a-zA-Z0-9_-]+:/.test(line) || /^  [a-zA-Z0-9_-]+:/.test(line)) {
        break;
      }
      blockLines.push(line);
    }
    return blockLines.join('\n');
  }

  it('excludes secrets, dependencies, and build artifacts in .dockerignore', async () => {
    const raw = await fs.readFile(path.join(repoRoot, '.dockerignore'), 'utf8');
    const entries = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));

    for (const required of [
      '.git',
      '.gitignore',
      '.env',
      '.env.*',
      'node_modules',
      'dist',
      'dist-server',
      'coverage',
      '*.log',
      '.DS_Store',
      'data',
    ]) {
      expect(entries).toContain(required);
    }

    expect(entries.some((entry) => /^!\.env($|\.)/.test(entry))).toBe(false);
  });

  it('configures multi-stage Dockerfile with non-root node user, zero runtime node_modules, and /api/health check', async () => {
    const dockerfile = await fs.readFile(
      path.join(repoRoot, 'Dockerfile'),
      'utf8',
    );

    expect(dockerfile).toContain('FROM node:22-alpine AS builder');
    expect(dockerfile).toContain('FROM node:22-alpine AS runtime');
    expect(dockerfile).toContain('RUN npm ci');
    expect(dockerfile).toContain('RUN npm run build');

    const [, runtimeStage] = dockerfile.split('FROM node:22-alpine AS runtime');
    expect(runtimeStage).toBeDefined();
    expect(runtimeStage).toContain('NODE_ENV=production');
    expect(runtimeStage).toContain('HOST=0.0.0.0');
    expect(runtimeStage).toContain('PORT=5852');
    expect(runtimeStage).toContain(
      'COPY --from=builder --chown=node:node /app/package.json ./',
    );
    expect(runtimeStage).toContain(
      'COPY --from=builder --chown=node:node /app/dist ./dist',
    );
    expect(runtimeStage).toContain(
      'COPY --from=builder --chown=node:node /app/dist-server ./dist-server',
    );
    expect(runtimeStage).toContain(
      'RUN mkdir -p /app/data && chown -R node:node /app/data',
    );
    expect(runtimeStage).not.toContain('node_modules');
    expect(runtimeStage).not.toMatch(/COPY\s+.*\.env/);

    const userLines = runtimeStage
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('USER '));
    expect(userLines[userLines.length - 1]).toBe('USER node');

    expect(runtimeStage).toContain('EXPOSE 5852');
    expect(runtimeStage).toContain('HEALTHCHECK');
    expect(runtimeStage).toContain('http://127.0.0.1:5852/api/health');
    expect(runtimeStage).toContain('CMD ["node", "dist-server/server/index.js"]');
  });

  it('configures docker-compose.yml with localhost-only port 5852, optional .env, HOST=0.0.0.0, host.docker.internal, and dev profile', async () => {
    const compose = await fs.readFile(
      path.join(repoRoot, 'docker-compose.yml'),
      'utf8',
    );

    // Ensure no wildcard port exposure (must stay bound to 127.0.0.1 on host)
    expect(compose).not.toMatch(/^\s*-\s*["']?(?:0\.0\.0\.0:)?5852:5852["']?\s*$/m);

    const prodBlock = extractComposeServiceBlock(compose, 'boxing-mate');
    expect(prodBlock).not.toContain('profiles:');
    expect(prodBlock).toContain('build: .');
    expect(prodBlock).toContain('restart: unless-stopped');
    expect(prodBlock).toContain('"127.0.0.1:5852:5852"');
    expect(prodBlock).toContain('./data:/app/data');
    expect(prodBlock).toContain('path: .env');
    expect(prodBlock).toContain('required: false');
    expect(prodBlock).toContain('HOST: "0.0.0.0"');
    expect(prodBlock).toContain('PORT: "5852"');
    expect(prodBlock).toContain('BOXING_MATE_DATA_DIR: "/app/data"');
    expect(prodBlock).toContain('"host.docker.internal:host-gateway"');

    const apiDevBlock = extractComposeServiceBlock(
      compose,
      'boxing-mate-api-dev',
    );
    expect(apiDevBlock).toContain('profiles:');
    expect(apiDevBlock).toContain('- dev');
    expect(apiDevBlock).toContain('target: builder');
    expect(apiDevBlock).toContain('"npm", "run", "dev:server"');
    expect(apiDevBlock).toContain('./data:/app/data');
    expect(apiDevBlock).toContain('path: .env');
    expect(apiDevBlock).toContain('required: false');
    expect(apiDevBlock).toContain('HOST: "0.0.0.0"');
    expect(apiDevBlock).toContain('BOXING_MATE_API_DEV: "1"');
    expect(apiDevBlock).toContain('PORT: "5853"');
    expect(apiDevBlock).toContain('BOXING_MATE_DATA_DIR: "/app/data"');
    expect(apiDevBlock).toContain('"host.docker.internal:host-gateway"');

    const webDevBlock = extractComposeServiceBlock(
      compose,
      'boxing-mate-web-dev',
    );
    expect(webDevBlock).toContain('profiles:');
    expect(webDevBlock).toContain('- dev');
    expect(webDevBlock).toContain('target: builder');
    expect(webDevBlock).toContain('"npm", "run", "dev"');
    expect(webDevBlock).toContain('"127.0.0.1:5852:5852"');
    expect(webDevBlock).toContain('VITE_HOST: "0.0.0.0"');
    expect(webDevBlock).toContain(
      'VITE_API_PROXY_TARGET: "http://boxing-mate-api-dev:5853"',
    );
    expect(webDevBlock).toContain('depends_on:');
    expect(webDevBlock).toContain('- boxing-mate-api-dev');

    const kokoroBlock = extractComposeServiceBlock(compose, 'kokoro-tts');
    expect(kokoroBlock).toContain('profiles:');
    expect(kokoroBlock).toContain('- kokoro');
    expect(kokoroBlock).toContain('ghcr.io/remsky/kokoro-fastapi-cpu:latest');
    expect(kokoroBlock).toContain('"127.0.0.1:8880:8880"');
  });

  it('preserves vite.config.ts defaults and supports VITE_HOST, VITE_API_PROXY_TARGET, and VITE_BASE_PATH overrides', async () => {
    vi.stubEnv('VITE_HOST', '');
    vi.stubEnv('VITE_API_PROXY_TARGET', '');
    vi.stubEnv('VITE_BASE_PATH', '');
    vi.resetModules();

    type ViteProxyEntry =
      | string
      | { target?: string; rewrite?: (p: string) => string };

    const defaultMod = (await import('../../vite.config.js')) as {
      base: string;
      default: {
        base?: string;
        server?: {
          host?: string;
          port?: number;
          strictPort?: boolean;
          allowedHosts?: string[];
          proxy?: Record<string, ViteProxyEntry>;
        };
        preview?: { host?: string; port?: number };
      };
    };
    expect(defaultMod.base).toBe('/boxingmate/');
    expect(defaultMod.default.base).toBe('/boxingmate/');
    expect(defaultMod.default.server?.host).toBe('127.0.0.1');
    expect(defaultMod.default.server?.port).toBe(5852);
    expect(defaultMod.default.server?.strictPort).toBe(true);
    expect(defaultMod.default.server?.allowedHosts).toContain('.ts.net');
    expect(defaultMod.default.server?.proxy?.['/api']).toBe(
      'http://127.0.0.1:5853',
    );
    const prefixedProxy = defaultMod.default.server?.proxy?.[
      '/boxingmate/api'
    ] as { target?: string; rewrite?: (p: string) => string } | undefined;
    expect(prefixedProxy?.target).toBe('http://127.0.0.1:5853');
    expect(prefixedProxy?.rewrite?.('/boxingmate/api/health')).toBe(
      '/api/health',
    );
    expect(prefixedProxy?.rewrite?.('/boxingmate/api')).toBe('/api');
    expect(defaultMod.default.preview?.host).toBe('127.0.0.1');
    expect(defaultMod.default.preview?.port).toBe(5852);

    vi.stubEnv('VITE_HOST', '0.0.0.0');
    vi.stubEnv('VITE_API_PROXY_TARGET', 'http://boxing-mate-api-dev:5853');
    vi.stubEnv('VITE_BASE_PATH', 'custom-gym');
    vi.resetModules();

    const overrideMod = (await import('../../vite.config.js')) as typeof defaultMod;
    expect(overrideMod.base).toBe('/custom-gym/');
    expect(overrideMod.default.base).toBe('/custom-gym/');
    expect(overrideMod.default.server?.host).toBe('0.0.0.0');
    expect(overrideMod.default.server?.proxy?.['/api']).toBe(
      'http://boxing-mate-api-dev:5853',
    );
    const customProxy = overrideMod.default.server?.proxy?.[
      '/custom-gym/api'
    ] as { target?: string; rewrite?: (p: string) => string } | undefined;
    expect(customProxy?.target).toBe('http://boxing-mate-api-dev:5853');
    expect(customProxy?.rewrite?.('/custom-gym/api/tts')).toBe('/api/tts');
    expect(overrideMod.default.preview?.host).toBe('0.0.0.0');

    vi.stubEnv('VITE_BASE_PATH', '/');
    vi.resetModules();
    const rootMod = (await import('../../vite.config.js')) as typeof defaultMod;
    expect(rootMod.base).toBe('/');
    expect(rootMod.default.base).toBe('/');
    expect(rootMod.default.server?.proxy?.['/api']).toBe(
      'http://boxing-mate-api-dev:5853',
    );
    expect(Object.keys(rootMod.default.server?.proxy ?? {})).toEqual(['/api']);
  });

  it('builds dist/index.html and base-independent manifest.webmanifest for both /boxingmate/ and VITE_BASE_PATH=/ and serves them via Node server, Vite Dev, and Vite Preview without 302 loops', async () => {
    const tempBuildOut = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-vite-dist-'));
    const rootBuildOut = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-vite-root-'));
    let prodServer: http.Server | null = null;
    let rootProdServer: http.Server | null = null;
    let apiBackend: http.Server | null = null;
    let devServer: { close(): Promise<void> } | null = null;
    let previewServer: { close(): Promise<void> } | null = null;

    try {
      const { build, createServer, preview } = await import('vite');

      // 1. Default /boxingmate/ production build
      vi.stubEnv('VITE_BASE_PATH', '');
      await build({
        root: repoRoot,
        configFile: path.join(repoRoot, 'vite.config.ts'),
        logLevel: 'silent',
        build: {
          outDir: tempBuildOut,
          emptyOutDir: true,
        },
      });

      const builtHtml = await fs.readFile(
        path.join(tempBuildOut, 'index.html'),
        'utf8',
      );
      expect(builtHtml).toContain('href="/boxingmate/manifest.webmanifest"');
      expect(builtHtml).toContain('href="/boxingmate/icon.svg"');
      expect(builtHtml).toMatch(/src="\/boxingmate\/assets\/index-[^"]+\.js"/);
      expect(builtHtml).toMatch(/href="\/boxingmate\/assets\/index-[^"]+\.css"/);
      expect(builtHtml).not.toMatch(/\s(?:src|href)="\/(?:assets|manifest\.webmanifest|icon\.svg)/);

      const builtManifest = JSON.parse(
        await fs.readFile(path.join(tempBuildOut, 'manifest.webmanifest'), 'utf8'),
      ) as {
        start_url: string;
        scope: string;
        icons: Array<{ src: string }>;
      };
      expect(builtManifest.start_url).toBe('./');
      expect(builtManifest.scope).toBe('./');
      expect(builtManifest.icons.every((icon) => icon.src === 'icon.svg')).toBe(
        true,
      );
      const prefixedManifestUrl = 'https://macmini.ts.net/boxingmate/manifest.webmanifest';
      expect(new URL(builtManifest.start_url, prefixedManifestUrl).pathname).toBe(
        '/boxingmate/',
      );
      expect(new URL(builtManifest.scope, prefixedManifestUrl).pathname).toBe(
        '/boxingmate/',
      );
      expect(new URL(builtManifest.icons[0].src, prefixedManifestUrl).pathname).toBe(
        '/boxingmate/icon.svg',
      );

      // Serve default built bundle through Node server
      prodServer = createBoxingMateServer({
        config: {
          host: '127.0.0.1',
          port: 0,
          distDir: tempBuildOut,
          llmProvider: 'none',
          ttsProvider: 'none',
        },
      });
      await new Promise<void>((resolve) => {
        prodServer!.listen(0, '127.0.0.1', () => resolve());
      });
      const prodAddr = prodServer.address() as AddressInfo;
      const prodBaseUrl = `http://127.0.0.1:${prodAddr.port}`;

      const jsMatch = /src="\/boxingmate\/(assets\/[^"]+\.js)"/.exec(builtHtml);
      expect(jsMatch).not.toBeNull();
      const strippedJsAssetPath = `/${jsMatch![1]}`;
      const prefixedJsAssetPath = `/boxingmate${strippedJsAssetPath}`;
      const builtJs = await fs.readFile(
        path.join(tempBuildOut, jsMatch![1]),
        'utf8',
      );
      expect(/["'`]\/boxingmate\/["'`]/.test(builtJs)).toBe(true);
      expect(/["'`]api\/health["'`]/.test(builtJs)).toBe(true);
      expect(/["'`]api\/summary["'`]/.test(builtJs)).toBe(true);
      expect(/["'`]api\/tts["'`]/.test(builtJs)).toBe(true);

      expect((await fetch(`${prodBaseUrl}/boxingmate/`)).status).toBe(200);
      expect((await fetch(`${prodBaseUrl}/`)).status).toBe(200);
      const assetRes = await fetch(`${prodBaseUrl}${prefixedJsAssetPath}`);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('content-type')).toContain(
        'application/javascript',
      );
      expect(
        (await fetch(`${prodBaseUrl}/boxingmate/manifest.webmanifest`)).status,
      ).toBe(200);

      // 2. Root-mounted VITE_BASE_PATH=/ build & manifest resolution
      vi.stubEnv('VITE_BASE_PATH', '/');
      await build({
        root: repoRoot,
        configFile: path.join(repoRoot, 'vite.config.ts'),
        logLevel: 'silent',
        build: {
          outDir: rootBuildOut,
          emptyOutDir: true,
        },
      });

      const rootHtml = await fs.readFile(
        path.join(rootBuildOut, 'index.html'),
        'utf8',
      );
      expect(rootHtml).toContain('href="/manifest.webmanifest"');
      expect(rootHtml).toContain('href="/icon.svg"');
      expect(rootHtml).toMatch(/src="\/assets\/index-[^"]+\.js"/);
      expect(rootHtml).not.toContain('/boxingmate/');

      const rootManifest = JSON.parse(
        await fs.readFile(path.join(rootBuildOut, 'manifest.webmanifest'), 'utf8'),
      ) as {
        start_url: string;
        scope: string;
        icons: Array<{ src: string }>;
      };
      const rootManifestUrl = 'https://macmini.ts.net/manifest.webmanifest';
      expect(new URL(rootManifest.start_url, rootManifestUrl).pathname).toBe('/');
      expect(new URL(rootManifest.scope, rootManifestUrl).pathname).toBe('/');
      expect(new URL(rootManifest.icons[0].src, rootManifestUrl).pathname).toBe(
        '/icon.svg',
      );

      rootProdServer = createBoxingMateServer({
        config: {
          host: '127.0.0.1',
          port: 0,
          basePath: '',
          distDir: rootBuildOut,
          llmProvider: 'none',
          ttsProvider: 'none',
        },
      });
      await new Promise<void>((resolve) => {
        rootProdServer!.listen(0, '127.0.0.1', () => resolve());
      });
      const rootProdPort = (rootProdServer.address() as AddressInfo).port;
      expect((await fetch(`http://127.0.0.1:${rootProdPort}/`)).status).toBe(200);
      expect(
        (await fetch(`http://127.0.0.1:${rootProdPort}/manifest.webmanifest`))
          .status,
      ).toBe(200);
      expect((await fetch(`http://127.0.0.1:${rootProdPort}/icon.svg`)).status).toBe(
        200,
      );

      // 3. Real Vite Dev & Preview servers behind Tailscale --set-path /boxingmate (stripped & prefixed)
      apiBackend = createBoxingMateServer({
        config: {
          host: '127.0.0.1',
          port: 0,
          llmProvider: 'none',
          ttsProvider: 'none',
        },
      });
      await new Promise<void>((resolve) => {
        apiBackend!.listen(0, '127.0.0.1', () => resolve());
      });
      const apiBackendPort = (apiBackend.address() as AddressInfo).port;

      vi.stubEnv('VITE_BASE_PATH', '');
      vi.stubEnv('VITE_API_PROXY_TARGET', `http://127.0.0.1:${apiBackendPort}`);

      // 3a. Vite Dev server (`createServer`)
      const createdDev = await createServer({
        root: repoRoot,
        configFile: path.join(repoRoot, 'vite.config.ts'),
        logLevel: 'silent',
        server: {
          host: '127.0.0.1',
          port: 0,
          strictPort: false,
        },
      });
      devServer = createdDev;
      await createdDev.listen();
      const devAddr = createdDev.httpServer?.address() as AddressInfo;
      const devUrl = `http://127.0.0.1:${devAddr.port}`;

      for (const route of [
        '/',
        '/?foo=1',
        '/boxingmate',
        '/boxingmate?foo=1',
        '/boxingmate/',
      ]) {
        const res = await fetch(`${devUrl}${route}`, { redirect: 'manual' });
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
        expect(await res.text()).toContain('Boxing Mate');
      }
      for (const assetPath of [
        '/@vite/client',
        '/boxingmate/@vite/client',
        '/src/main.tsx',
        '/boxingmate/src/main.tsx',
        '/manifest.webmanifest',
        '/boxingmate/manifest.webmanifest',
        '/icon.svg',
        '/boxingmate/icon.svg',
      ]) {
        const res = await fetch(`${devUrl}${assetPath}`, { redirect: 'manual' });
        expect(res.status).toBe(200);
      }
      for (const apiRoute of ['/api/health', '/boxingmate/api/health']) {
        const res = await fetch(`${devUrl}${apiRoute}`, { redirect: 'manual' });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
          ok: true,
          port: apiBackendPort,
          basePath: '/boxingmate',
        });
      }

      // 3b. Vite Preview server (`preview`)
      const createdPreview = await preview({
        root: repoRoot,
        configFile: path.join(repoRoot, 'vite.config.ts'),
        logLevel: 'silent',
        build: {
          outDir: tempBuildOut,
        },
        preview: {
          host: '127.0.0.1',
          port: 0,
          strictPort: false,
        },
      });
      previewServer = createdPreview;
      const previewAddr = createdPreview.httpServer.address() as AddressInfo;
      const previewUrl = `http://127.0.0.1:${previewAddr.port}`;

      for (const route of [
        '/',
        '/?foo=1',
        '/boxingmate',
        '/boxingmate?foo=1',
        '/boxingmate/',
      ]) {
        const res = await fetch(`${previewUrl}${route}`, { redirect: 'manual' });
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
        expect(await res.text()).toContain('/boxingmate/assets/');
      }
      for (const assetPath of [
        strippedJsAssetPath,
        prefixedJsAssetPath,
        '/manifest.webmanifest',
        '/boxingmate/manifest.webmanifest',
        '/icon.svg',
        '/boxingmate/icon.svg',
      ]) {
        const res = await fetch(`${previewUrl}${assetPath}`, {
          redirect: 'manual',
        });
        expect(res.status).toBe(200);
      }
      for (const apiRoute of ['/api/health', '/boxingmate/api/health']) {
        const res = await fetch(`${previewUrl}${apiRoute}`, {
          redirect: 'manual',
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
          ok: true,
          port: apiBackendPort,
          basePath: '/boxingmate',
        });
      }
    } finally {
      if (devServer) {
        await devServer.close();
      }
      if (previewServer) {
        await previewServer.close();
      }
      if (apiBackend) {
        await new Promise<void>((resolve) => apiBackend!.close(() => resolve()));
      }
      if (rootProdServer) {
        await new Promise<void>((resolve) =>
          rootProdServer!.close(() => resolve()),
        );
      }
      if (prodServer) {
        await new Promise<void>((resolve) => prodServer!.close(() => resolve()));
      }
      await fs.rm(tempBuildOut, { recursive: true, force: true });
      await fs.rm(rootBuildOut, { recursive: true, force: true });
    }
  });
});

