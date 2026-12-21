// @vitest-environment node
import fs from 'node:fs/promises';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RoundTelemetry } from '../../src/core/types.js';
import { getPrimaryPersonaCuePhrases } from '../../src/core/voice.js';
import { createBoxingMateServer } from '../app.js';
import {
  MAX_PIN_FAILURES,
  MAX_TRACKED_IPS,
  PIN_WINDOW_MS,
  PinRateLimiter,
  readPinHeader,
  verifyPinConstantTime,
} from '../auth.js';
import {
  DEFAULT_VOICE_CLONE_TIMEOUT_MS,
  MAX_VOICE_CLONE_TIMEOUT_MS,
  loadServerConfig,
  resolveVoiceCloningStatus,
  sanitizeAccessPin,
} from '../config.js';
import { TtsAudioCache, type TtsFetchLike } from '../tts.js';
import {
  MAX_DISK_CACHE_CLIPS_PER_PROFILE,
  MAX_DISK_CACHE_CLIP_BYTES,
  MAX_VOICE_PROFILES,
  MAX_VOICE_SAMPLE_BYTES,
  VOICE_PROFILE_ID_RE,
  VoiceProfileStore,
  hashCueText,
} from '../voiceProfiles.js';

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

function makeSampleBase64(bytes = 2048, fillByte = 0x55): string {
  return Buffer.alloc(bytes, fillByte).toString('base64');
}

function sendRawHttpRequest(options: {
  host: string;
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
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

describe('PIN gate config & server/auth primitives', () => {
  it('sanitizes BOXING_MATE_PIN, BOXING_MATE_DATA_DIR, and local voice-cloning config', () => {
    expect(sanitizeAccessPin(undefined)).toBeNull();
    expect(sanitizeAccessPin('')).toBeNull();
    expect(sanitizeAccessPin('   ')).toBeNull();
    expect(sanitizeAccessPin('123')).toBeNull();
    expect(sanitizeAccessPin('1234\n')).toBeNull();
    expect(sanitizeAccessPin('1234\u0000')).toBeNull();
    expect(sanitizeAccessPin('a'.repeat(257))).toBeNull();
    expect(sanitizeAccessPin('  4829  ')).toBe('4829');

    const cwd = path.resolve(os.tmpdir(), 'bm-config-test');
    const defaults = loadServerConfig({ cwd, loadDotEnv: false, env: {} });
    expect(defaults.accessPin).toBeNull();
    expect(defaults.dataDir).toBe(path.join(cwd, 'data'));
    expect(defaults.localVoiceCloneUrl).toBeNull();
    expect(defaults.localVoiceCloneApiKey).toBeNull();
    expect(defaults.voiceCloneTimeoutMs).toBe(DEFAULT_VOICE_CLONE_TIMEOUT_MS);
    expect(resolveVoiceCloningStatus(defaults)).toEqual({
      configured: false,
      provider: 'none',
    });

    const configured = loadServerConfig({
      cwd,
      loadDotEnv: false,
      env: {
        BOXING_MATE_PIN: ' 90210 ',
        BOXING_MATE_DATA_DIR: 'custom-data',
        LOCAL_VOICE_CLONE_URL: 'http://127.0.0.1:8890/synthesize',
        LOCAL_VOICE_CLONE_API_KEY: '  clone-secret  ',
        VOICE_CLONE_TIMEOUT_MS: '500000',
      },
    });
    expect(configured.accessPin).toBe('90210');
    expect(configured.dataDir).toBe(path.join(cwd, 'custom-data'));
    expect(configured.localVoiceCloneUrl).toBe(
      'http://127.0.0.1:8890/synthesize',
    );
    expect(configured.localVoiceCloneApiKey).toBe('clone-secret');
    expect(configured.voiceCloneTimeoutMs).toBe(MAX_VOICE_CLONE_TIMEOUT_MS);
    expect(resolveVoiceCloningStatus(configured)).toEqual({
      configured: true,
      provider: 'local',
    });

    const unsafe = loadServerConfig({
      cwd,
      loadDotEnv: false,
      env: {
        BOXING_MATE_PIN: '12',
        BOXING_MATE_DATA_DIR: 'bad\u0000path',
        LOCAL_VOICE_CLONE_URL: 'http://user:pass@127.0.0.1:8890/synthesize',
        LOCAL_VOICE_CLONE_API_KEY: 'bad\r\nkey',
        VOICE_CLONE_TIMEOUT_MS: 'not-a-number',
      },
    });
    expect(unsafe.accessPin).toBeNull();
    expect(unsafe.dataDir).toBe(path.join(cwd, 'data'));
    expect(unsafe.localVoiceCloneUrl).toBeNull();
    expect(unsafe.localVoiceCloneApiKey).toBeNull();
    expect(unsafe.voiceCloneTimeoutMs).toBe(DEFAULT_VOICE_CLONE_TIMEOUT_MS);
    expect(resolveVoiceCloningStatus(unsafe)).toEqual({
      configured: false,
      provider: 'none',
    });
  });

  it('verifies PINs in constant time regardless of differing lengths or control chars', () => {
    expect(verifyPinConstantTime('4829', '4829')).toBe(true);
    expect(verifyPinConstantTime('4829', '4820')).toBe(false);
    expect(verifyPinConstantTime('4829', '4')).toBe(false);
    expect(verifyPinConstantTime('4829', '482900000000000')).toBe(false);
    expect(verifyPinConstantTime('4829', '')).toBe(false);
    expect(verifyPinConstantTime('4829', '4829\n')).toBe(false);
    expect(verifyPinConstantTime('4829', null)).toBe(false);
    expect(verifyPinConstantTime('4829', 4829)).toBe(false);
  });

  it('rate-limits failed PIN attempts with injectable clock and bounded IP map', () => {
    let now = 1_000_000;
    const limiter = new PinRateLimiter({
      maxFailures: MAX_PIN_FAILURES,
      windowMs: PIN_WINDOW_MS,
      maxEntries: MAX_TRACKED_IPS,
      nowMs: () => now,
    });

    for (let i = 0; i < MAX_PIN_FAILURES - 1; i += 1) {
      expect(limiter.recordFailure('127.0.0.1').allowed).toBe(true);
      expect(limiter.check('127.0.0.1').allowed).toBe(true);
    }

    const tenth = limiter.recordFailure('127.0.0.1');
    expect(tenth.allowed).toBe(false);
    expect(tenth.retryAfterSeconds).toBeGreaterThan(0);
    expect(limiter.check('127.0.0.1').allowed).toBe(false);

    // Unrelated IP stays allowed
    expect(limiter.check('10.0.0.2').allowed).toBe(true);

    // Window expiry resets automatically
    now += PIN_WINDOW_MS;
    expect(limiter.check('127.0.0.1').allowed).toBe(true);

    // Success clears prior failures immediately
    limiter.recordFailure('10.0.0.3');
    limiter.recordFailure('10.0.0.3');
    limiter.recordSuccess('10.0.0.3');
    expect(limiter.size).toBe(0);

    // Bounded capacity evicts oldest without unbounded growth
    for (let i = 0; i < MAX_TRACKED_IPS + 50; i += 1) {
      limiter.recordFailure(`192.0.2.${i}`);
    }
    expect(limiter.size).toBe(MAX_TRACKED_IPS);

    // Expired entries are pruned before active entries when full
    const shortLimiter = new PinRateLimiter({
      maxFailures: 2,
      windowMs: 1000,
      maxEntries: 2,
      nowMs: () => now,
    });
    shortLimiter.recordFailure('ip-expired');
    now += 1500;
    shortLimiter.recordFailure('ip-fresh-1');
    shortLimiter.recordFailure('ip-fresh-2');
    expect(shortLimiter.size).toBe(2);
    expect(shortLimiter.check('ip-expired').allowed).toBe(true);
  });
});

describe('HTTP PIN gate, voice profiles CRUD, local cloning TTS, disk cache, and prewarm', () => {
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];

  async function makeTempDir(prefix = 'bm-vc-'): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function startServer(
    options: Parameters<typeof createBoxingMateServer>[0],
  ): Promise<{ server: http.Server; port: number; baseUrl: string }> {
    const server = createBoxingMateServer(options);
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return { server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` };
  }

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps API open when BOXING_MATE_PIN is unset and reports pinRequired: false', async () => {
    const dataDir = await makeTempDir();
    const { baseUrl, port } = await startServer({
      config: { dataDir, llmProvider: 'none', ttsProvider: 'none' },
    });

    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      ok: true,
      port,
      basePath: '/boxingmate',
      llm: { configured: false, provider: 'none' },
      tts: { configured: false, provider: 'none' },
      pinRequired: false,
      voiceCloning: { configured: false, provider: 'none' },
    });

    const verifyRes = await fetch(`${baseUrl}/api/auth/verify`, {
      method: 'POST',
    });
    expect(verifyRes.status).toBe(200);
    expect(await verifyRes.json()).toEqual({ ok: true, pinRequired: false });

    const voicesRes = await fetch(`${baseUrl}/api/voices`);
    expect(voicesRes.status).toBe(200);
    expect(await voicesRes.json()).toEqual({ voices: [] });

    const summaryRes = await fetch(`${baseUrl}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: makeTelemetry(),
      }),
    });
    expect(summaryRes.status).toBe(200);
  });

  it('enforces X-Boxing-Mate-Pin on protected routes, keeps /api/health public without leaks, and rate-limits after 10 failures', async () => {
    const dataDir = await makeTempDir();
    const pin = '7391';
    const cloneUrl = 'http://127.0.0.1:8890/synthesize';
    const cloneKey = 'super-secret-clone-key';

    const { baseUrl, port } = await startServer({
      config: {
        dataDir,
        accessPin: pin,
        localVoiceCloneUrl: cloneUrl,
        localVoiceCloneApiKey: cloneKey,
        llmProvider: 'none',
        ttsProvider: 'none',
      },
    });

    // Public health check never leaks secrets
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthText = await healthRes.text();
    expect(healthText).not.toContain(pin);
    expect(healthText).not.toContain(cloneUrl);
    expect(healthText).not.toContain(cloneKey);
    expect(JSON.parse(healthText)).toEqual({
      ok: true,
      port,
      basePath: '/boxingmate',
      llm: { configured: false, provider: 'none' },
      tts: { configured: false, provider: 'none' },
      pinRequired: true,
      voiceCloning: { configured: true, provider: 'local' },
    });

    // Verify endpoint method/body validation
    expect((await fetch(`${baseUrl}/api/auth/verify`)).status).toBe(405);
    expect(
      (
        await fetch(`${baseUrl}/api/auth/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{bad-json',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/auth/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/boxingmate/api/auth/verify`, {
          method: 'POST',
          headers: { 'X-Boxing-Mate-Pin': pin },
        })
      ).status,
    ).toBe(200);

    // Oversized auth body -> 413
    const hugeAuth = await sendRawHttpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/auth/verify',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: 'x'.repeat(5000) }),
    });
    expect(hugeAuth.statusCode).toBe(413);

    // Missing/wrong PIN -> 401 across all protected routes
    const sampleId = 'vp_0123456789abcdef';
    const protectedChecks = [
      () =>
        fetch(`${baseUrl}/api/summary`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            persona: 'default_male',
            telemetry: makeTelemetry(),
          }),
        }),
      () =>
        fetch(`${baseUrl}/api/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'Hands up!', persona: 'default_male' }),
        }),
      () => fetch(`${baseUrl}/api/voices`),
      () =>
        fetch(`${baseUrl}/api/voices`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Coach',
            consent: true,
            mimeType: 'audio/wav',
            audioBase64: makeSampleBase64(),
          }),
        }),
      () =>
        fetch(`${baseUrl}/api/voices/${sampleId}`, {
          method: 'DELETE',
        }),
      () =>
        fetch(`${baseUrl}/api/voices/${sampleId}/prewarm`, {
          method: 'POST',
        }),
    ];

    // Use fresh server for clean rate-limit counter check of valid/invalid header access
    const second = await startServer({
      config: {
        dataDir,
        accessPin: pin,
        llmProvider: 'none',
        ttsProvider: 'none',
      },
    });
    for (let i = 0; i < protectedChecks.length; i += 1) {
      const res = await protectedChecks[i]();
      expect(res.status).toBe(401);
    }

    // Valid PIN works on protected endpoints
    const okVoices = await fetch(`${second.baseUrl}/api/voices`, {
      headers: { 'X-Boxing-Mate-Pin': pin },
    });
    expect(okVoices.status).toBe(200);
    const okSummary = await fetch(`${second.baseUrl}/api/summary`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Boxing-Mate-Pin': pin,
      },
      body: JSON.stringify({
        persona: 'default_male',
        telemetry: makeTelemetry(),
      }),
    });
    expect(okSummary.status).toBe(200);

    // Trigger 429 after 10 failures (even with spoofed X-Forwarded-For rotation)
    const rateServer = await startServer({
      config: {
        dataDir,
        accessPin: pin,
        llmProvider: 'none',
        ttsProvider: 'none',
      },
    });
    for (let i = 0; i < MAX_PIN_FAILURES; i += 1) {
      const failRes = await fetch(`${rateServer.baseUrl}/api/auth/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ pin: 'wrong' }),
      });
      expect(failRes.status).toBe(401);
    }

    // 11th request (even with the correct PIN!) must be blocked with 429 + Retry-After
    const blockedAuth = await fetch(`${rateServer.baseUrl}/api/auth/verify`, {
      method: 'POST',
      headers: {
        'X-Boxing-Mate-Pin': pin,
        'X-Forwarded-For': '198.51.100.99',
      },
    });
    expect(blockedAuth.status).toBe(429);
    expect(Number(blockedAuth.headers.get('retry-after'))).toBeGreaterThan(0);

    const blockedVoices = await fetch(`${rateServer.baseUrl}/api/voices`, {
      headers: { 'X-Boxing-Mate-Pin': pin },
    });
    expect(blockedVoices.status).toBe(429);
    expect(Number(blockedVoices.headers.get('retry-after'))).toBeGreaterThan(0);

    // Duplicate X-Boxing-Mate-Pin headers are rejected
    const dupServer = await startServer({
      config: {
        dataDir,
        accessPin: pin,
        llmProvider: 'none',
        ttsProvider: 'none',
      },
    });
    const dupRes = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: dupServer.port,
          method: 'GET',
          path: '/api/voices',
          headers: { 'X-Boxing-Mate-Pin': [pin, '0000'] },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(dupRes).toBe(401);
  });

  it('supports voice profiles CRUD, strict validation, max 12 cap, concurrent writes, path-traversal blocking, and full deletion', async () => {
    const dataDir = await makeTempDir();
    const { baseUrl, port } = await startServer({
      config: { dataDir, llmProvider: 'none', ttsProvider: 'none' },
    });

    // Method enforcement
    const putVoices = await fetch(`${baseUrl}/api/voices`, { method: 'PUT' });
    expect(putVoices.status).toBe(405);
    expect(putVoices.headers.get('allow')).toBe('GET, POST');
    expect(
      (await fetch(`${baseUrl}/api/voices/vp_0123456789abcdef`)).status,
    ).toBe(405);
    expect(
      (await fetch(`${baseUrl}/api/voices/vp_0123456789abcdef/prewarm`)).status,
    ).toBe(405);

    // Invalid payloads -> 400
    const badPayloads = [
      { name: 'Coach', mimeType: 'audio/wav', audioBase64: makeSampleBase64() }, // missing consent
      {
        name: 'Coach',
        consent: false,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
      },
      {
        name: 'Coach',
        consent: 'true',
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
      },
      {
        name: 'Coach',
        consent: true,
        mimeType: 'image/png',
        audioBase64: makeSampleBase64(),
      },
      {
        name: 'Coach',
        consent: true,
        mimeType: 'audio/wav\r\nX-Injected: 1',
        audioBase64: makeSampleBase64(),
      },
      {
        name: '   ',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
      },
      {
        name: 'Coach\nBad',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
      },
      {
        name: 'A'.repeat(41),
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
      },
      {
        name: 'Coach',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: '!!!invalid!!!',
      },
      {
        name: 'Coach',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: Buffer.alloc(512, 1).toString('base64'),
      },
      {
        name: 'Coach',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
        durationSeconds: 0,
      },
      {
        name: 'Coach',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
        durationSeconds: 121,
      },
    ];
    for (const payload of badPayloads) {
      const res = await fetch(`${baseUrl}/api/voices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
    }

    // Oversized decoded sample (> 10 MB) -> 413
    const oversizedRes = await fetch(`${baseUrl}/api/voices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Too Big',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: Buffer.alloc(MAX_VOICE_SAMPLE_BYTES + 1, 7).toString(
          'base64',
        ),
      }),
    });
    expect(oversizedRes.status).toBe(413);

    // Valid creation (with codecs parameter stripped cleanly)
    const createRes = await fetch(`${baseUrl}/api/voices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '  Coach Tony  ',
        consent: true,
        mimeType: 'audio/webm; codecs=opus',
        audioBase64: makeSampleBase64(2048, 0x33),
        durationSeconds: 12.5,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      voice: {
        id: string;
        name: string;
        mimeType: string;
        sizeBytes: number;
        durationSeconds: number | null;
        createdAt: string;
        prewarmedCount: number;
      };
    };
    const created = createdJson.voice;
    expect(created.id).toMatch(VOICE_PROFILE_ID_RE);
    expect(created.name).toBe('Coach Tony');
    expect(created.mimeType).toBe('audio/webm');
    expect(created.sizeBytes).toBe(2048);
    expect(created.durationSeconds).toBe(12.5);
    expect(created.prewarmedCount).toBe(0);

    // Verify GET /api/voices never leaks filesystem paths or internal ext
    const listRes = await fetch(`${baseUrl}/api/voices`);
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain(dataDir);
    expect(listText).not.toContain('sample.webm');
    expect(listText).not.toContain('"ext"');
    expect(JSON.parse(listText)).toEqual({ voices: [created] });

    // Path traversal & malformed IDs rejected
    for (const rawPath of [
      '/api/voices/../etc',
      '/api/voices/%2e%2e',
      '/api/voices/vp_short',
      '/api/voices/not-an-id',
      '/api/voices/foo%2fbar',
    ]) {
      const res = await sendRawHttpRequest({
        host: '127.0.0.1',
        port,
        method: 'DELETE',
        path: rawPath,
      });
      expect([400, 403, 404]).toContain(res.statusCode);
    }

    // Seed a disk cache clip for created profile so we can verify delete wipes cache too
    const store = new VoiceProfileStore({ dataDir });
    await store.writeCachedClip(
      created.id,
      'Left hand up!',
      Buffer.from('fake-audio'),
      'audio/wav',
    );
    const cacheDir = path.join(dataDir, 'tts-cache', created.id);
    const sampleDir = path.join(dataDir, 'voices', created.id);
    expect(await fs.stat(cacheDir)).toBeTruthy();
    expect(await fs.stat(sampleDir)).toBeTruthy();

    // Concurrent creates up to MAX_VOICE_PROFILES (1 already exists -> add 11 more)
    const concurrentBatch = await Promise.all(
      Array.from({ length: MAX_VOICE_PROFILES - 1 }, (_, i) =>
        fetch(`${baseUrl}/api/voices`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: `Voice ${i + 2}`,
            consent: true,
            mimeType: 'audio/mpeg',
            audioBase64: makeSampleBase64(1024, i + 1),
          }),
        }),
      ),
    );
    for (const r of concurrentBatch) {
      expect(r.status).toBe(201);
    }

    // 13th profile hits max cap -> 409 Conflict
    const overflowRes = await fetch(`${baseUrl}/api/voices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Overflow',
        consent: true,
        mimeType: 'audio/ogg',
        audioBase64: makeSampleBase64(1024, 99),
      }),
    });
    expect(overflowRes.status).toBe(409);

    const allProfiles = (await (await fetch(`${baseUrl}/api/voices`)).json()) as {
      voices: Array<{ id: string }>;
    };
    expect(allProfiles.voices).toHaveLength(MAX_VOICE_PROFILES);

    // Delete removes metadata, sample directory, AND disk cache directory
    const delRes = await fetch(`${baseUrl}/api/voices/${created.id}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, id: created.id });

    await expect(fs.stat(sampleDir)).rejects.toThrow();
    await expect(fs.stat(cacheDir)).rejects.toThrow();

    // Second delete returns 404
    const delAgain = await fetch(`${baseUrl}/api/voices/${created.id}`, {
      method: 'DELETE',
    });
    expect(delAgain.status).toBe(404);
  });

  it('bounds persistent disk cue cache to 128 clips per profile and refuses orphaned/oversized/corrupt clips', async () => {
    const dataDir = await makeTempDir();
    let tick = Date.parse('2026-01-01T00:00:00.000Z');
    const store = new VoiceProfileStore({
      dataDir,
      now: () => new Date((tick += 1000)),
    });

    const profile = await store.createProfile({
      name: 'Cache Test',
      consent: true,
      mimeType: 'audio/wav',
      ext: 'wav',
      audioBuffer: Buffer.alloc(1024, 0x22),
      durationSeconds: 5,
    });

    // Oversized clip skipped
    expect(
      await store.writeCachedClip(
        profile.id,
        'too big',
        Buffer.alloc(MAX_DISK_CACHE_CLIP_BYTES + 1, 1),
        'audio/wav',
      ),
    ).toBe(false);

    // Orphaned profile ID skipped
    expect(
      await store.writeCachedClip(
        'vp_0000000000000000',
        'orphan',
        Buffer.from('ok'),
        'audio/wav',
      ),
    ).toBe(false);

    // Fill 129 unique clips -> oldest ("cue-0") evicted
    for (let i = 0; i <= MAX_DISK_CACHE_CLIPS_PER_PROFILE; i += 1) {
      expect(
        await store.writeCachedClip(
          profile.id,
          `cue-${i}`,
          Buffer.from(`audio-${i}`),
          'audio/wav',
        ),
      ).toBe(true);
    }

    expect(await store.readCachedClip(profile.id, 'cue-0')).toBeNull();
    const newest = await store.readCachedClip(
      profile.id,
      `cue-${MAX_DISK_CACHE_CLIPS_PER_PROFILE}`,
    );
    expect(newest?.audio.toString('utf8')).toBe(
      `audio-${MAX_DISK_CACHE_CLIPS_PER_PROFILE}`,
    );

    // Corrupt size mismatch returns null cleanly
    const corruptHash = hashCueText(`cue-${MAX_DISK_CACHE_CLIPS_PER_PROFILE}`);
    await fs.writeFile(
      path.join(dataDir, 'tts-cache', profile.id, `${corruptHash}.bin`),
      Buffer.from('short'),
    );
    expect(
      await store.readCachedClip(
        profile.id,
        `cue-${MAX_DISK_CACHE_CLIPS_PER_PROFILE}`,
      ),
    ).toBeNull();
  });

  it('routes POST /api/tts voiceProfileId through local cloning server, persists disk cache across restarts, and prewarms core cues', async () => {
    const dataDir = await makeTempDir();
    const sampleBytes = Buffer.alloc(1500, 0x42);

    // 1. Server with cloning unconfigured returns 503 for voiceProfileId
    const unconfServer = await startServer({
      config: { dataDir, llmProvider: 'none', ttsProvider: 'none' },
    });
    const createRes = await fetch(`${unconfServer.baseUrl}/api/voices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'My Voice',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: sampleBytes.toString('base64'),
      }),
    });
    expect(createRes.status).toBe(201);
    const { voice } = (await createRes.json()) as { voice: { id: string } };

    // Bad/nonexistent voiceProfileId
    expect(
      (
        await fetch(`${unconfServer.baseUrl}/api/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: 'Guard up!',
            persona: 'custom',
            voiceProfileId: '../evil',
          }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${unconfServer.baseUrl}/api/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: 'Guard up!',
            persona: 'custom',
            voiceProfileId: 'vp_0000000000000000',
          }),
        })
      ).status,
    ).toBe(404);

    // Unconfigured cloning server -> 503 JSON for both /api/tts and /prewarm
    const unconfTts = await fetch(`${unconfServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Guard up!',
        persona: 'custom',
        voiceProfileId: voice.id,
      }),
    });
    expect(unconfTts.status).toBe(503);
    expect(await unconfTts.json()).toEqual({
      error: 'Local voice cloning server not configured',
    });

    expect(
      (
        await fetch(`${unconfServer.baseUrl}/api/voices/vp_0000000000000000/prewarm`, {
          method: 'POST',
        })
      ).status,
    ).toBe(404);
    const unconfPrewarm = await fetch(
      `${unconfServer.baseUrl}/api/voices/${voice.id}/prewarm`,
      { method: 'POST' },
    );
    expect(unconfPrewarm.status).toBe(503);

    // 2. Server with configured mock local cloning upstream
    const cloneCalls: Array<{
      url: string;
      headers?: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];
    const mockCloneFetch: TtsFetchLike = async (url, init) => {
      const parsed = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
      cloneCalls.push({ url, headers: init?.headers, body: parsed });
      const wavPayload = Buffer.from(`WAV:${String(parsed.text)}`);
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'audio/wav' },
        arrayBuffer: async () =>
          wavPayload.buffer.slice(
            wavPayload.byteOffset,
            wavPayload.byteOffset + wavPayload.byteLength,
          ),
      };
    };

    const cache1 = new TtsAudioCache();
    const server1 = await startServer({
      config: {
        dataDir,
        localVoiceCloneUrl: 'http://127.0.0.1:8890/synthesize',
        localVoiceCloneApiKey: 'clone-bearer-token',
        voiceCloneTimeoutMs: 5000,
        llmProvider: 'none',
        ttsProvider: 'none',
      },
      ttsFetch: mockCloneFetch,
      ttsCache: cache1,
    });

    // First request -> MISS, calls upstream with reference sample + Bearer token
    const missRes = await fetch(`${server1.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Snap that jab!',
        persona: 'custom',
        voiceProfileId: voice.id,
      }),
    });
    expect(missRes.status).toBe(200);
    expect(missRes.headers.get('content-type')).toBe('audio/wav');
    expect(missRes.headers.get('x-tts-provider')).toBe('local');
    expect(missRes.headers.get('x-tts-cache')).toBe('MISS');
    expect(await missRes.text()).toBe('WAV:Snap that jab!');
    expect(cloneCalls).toHaveLength(1);
    expect(cloneCalls[0].url).toBe('http://127.0.0.1:8890/synthesize');
    expect(cloneCalls[0].headers?.Authorization).toBe(
      'Bearer clone-bearer-token',
    );
    expect(cloneCalls[0].body).toEqual({
      text: 'Snap that jab!',
      persona: 'custom',
      voiceProfileId: voice.id,
      sampleBase64: sampleBytes.toString('base64'),
      sampleMimeType: 'audio/wav',
      sampleFileName: 'sample.wav',
    });

    // Second request hits in-memory LRU cache -> HIT
    const memHitRes = await fetch(`${server1.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Snap that jab!',
        persona: 'custom',
        voiceProfileId: voice.id,
      }),
    });
    expect(memHitRes.status).toBe(200);
    expect(memHitRes.headers.get('x-tts-cache')).toBe('HIT');
    expect(cloneCalls).toHaveLength(1);

    // Long text (> 160 chars) -> BYPASS, not stored on disk
    const longText = 'A'.repeat(170);
    const bypassRes = await fetch(`${server1.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: longText,
        persona: 'custom',
        voiceProfileId: voice.id,
      }),
    });
    expect(bypassRes.status).toBe(200);
    expect(bypassRes.headers.get('x-tts-cache')).toBe('BYPASS');
    expect(cloneCalls).toHaveLength(2);

    // Brand-new server instance pointing at SAME dataDir (fresh empty LRU!) -> disk HIT without upstream call!
    const server2 = await startServer({
      config: {
        dataDir,
        localVoiceCloneUrl: 'http://127.0.0.1:8890/synthesize',
        llmProvider: 'none',
        ttsProvider: 'none',
      },
      ttsFetch: mockCloneFetch,
      ttsCache: new TtsAudioCache(),
    });
    const diskHitRes = await fetch(`${server2.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Snap that jab!',
        persona: 'custom',
        voiceProfileId: voice.id,
      }),
    });
    expect(diskHitRes.status).toBe(200);
    expect(diskHitRes.headers.get('x-tts-cache')).toBe('HIT');
    expect(await diskHitRes.text()).toBe('WAV:Snap that jab!');
    expect(cloneCalls).toHaveLength(2);

    // Prewarm populates disk cache for all primary custom cues
    const expectedPhrases = getPrimaryPersonaCuePhrases('custom');
    const prewarmRes = await fetch(
      `${server2.baseUrl}/api/voices/${voice.id}/prewarm`,
      { method: 'POST' },
    );
    expect(prewarmRes.status).toBe(200);
    expect(await prewarmRes.json()).toEqual({
      ok: true,
      profileId: voice.id,
      synthesized: expectedPhrases.length,
      cached: 0,
      total: expectedPhrases.length,
    });
    expect(cloneCalls).toHaveLength(2 + expectedPhrases.length);

    const listedAfterPrewarm = (await (
      await fetch(`${server2.baseUrl}/api/voices`)
    ).json()) as { voices: Array<{ id: string; prewarmedCount: number }> };
    expect(listedAfterPrewarm.voices[0].prewarmedCount).toBe(
      expectedPhrases.length,
    );

    // Re-running prewarm on a brand-new server hits disk cache for ALL cues
    const server3 = await startServer({
      config: {
        dataDir,
        localVoiceCloneUrl: 'http://127.0.0.1:8890/synthesize',
        llmProvider: 'none',
        ttsProvider: 'none',
      },
      ttsFetch: mockCloneFetch,
      ttsCache: new TtsAudioCache(),
    });
    const prewarmCachedRes = await fetch(
      `${server3.baseUrl}/api/voices/${voice.id}/prewarm`,
      { method: 'POST' },
    );
    expect(prewarmCachedRes.status).toBe(200);
    expect(await prewarmCachedRes.json()).toEqual({
      ok: true,
      profileId: voice.id,
      synthesized: 0,
      cached: expectedPhrases.length,
      total: expectedPhrases.length,
    });
    expect(cloneCalls).toHaveLength(2 + expectedPhrases.length);

    // Deleting profile evicts in-memory LRU and blocks future TTS lookups (404)
    expect(
      (
        await fetch(`${server1.baseUrl}/api/voices/${voice.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(200);
    expect(cache1.size).toBe(0);
    const afterDeleteTts = await fetch(`${server1.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Snap that jab!',
        persona: 'custom',
        voiceProfileId: voice.id,
      }),
    });
    expect(afterDeleteTts.status).toBe(404);
  });

  it('maps local voice-cloning upstream errors and timeouts to 502/504', async () => {
    const dataDir = await makeTempDir();
    const failingFetch: TtsFetchLike = async () => ({
      ok: true,
      status: 200,
      headers: { 'content-type': 'text/html' },
      arrayBuffer: async () => Buffer.from('not-audio').buffer,
    });
    const timeoutFetch: TtsFetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
      });

    const failServer = await startServer({
      config: {
        dataDir,
        localVoiceCloneUrl: 'http://127.0.0.1:8890/synthesize',
        llmProvider: 'none',
        ttsProvider: 'none',
      },
      ttsFetch: failingFetch,
    });
    const createRes = await fetch(`${failServer.baseUrl}/api/voices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Err Voice',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
      }),
    });
    const { voice } = (await createRes.json()) as { voice: { id: string } };

    expect(
      (
        await fetch(`${failServer.baseUrl}/api/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: 'Guard!',
            persona: 'custom',
            voiceProfileId: voice.id,
          }),
        })
      ).status,
    ).toBe(502);

    const timeoutServer = await startServer({
      config: {
        dataDir,
        localVoiceCloneUrl: 'http://127.0.0.1:8890/synthesize',
        voiceCloneTimeoutMs: 30,
        llmProvider: 'none',
        ttsProvider: 'none',
      },
      ttsFetch: timeoutFetch,
    });
    expect(
      (
        await fetch(`${timeoutServer.baseUrl}/api/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: 'Guard!',
            persona: 'custom',
            voiceProfileId: voice.id,
          }),
        })
      ).status,
    ).toBe(504);
  });

  it('rejects duplicate raw X-Boxing-Mate-Pin headers even when accessPin matches Node comma-joined value', async () => {
    const dataDir = await makeTempDir();
    const { baseUrl, port } = await startServer({
      config: {
        dataDir,
        accessPin: '1234, 5678',
        llmProvider: 'none',
        ttsProvider: 'none',
      },
    });

    const sendRawTcp = (rawRequest: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
          socket.write(rawRequest);
        });
        let data = '';
        socket.on('data', (chunk) => {
          data += chunk.toString('utf8');
        });
        socket.on('end', () => {
          const match = /^HTTP\/1\.\d (\d{3})\b/.exec(data);
          resolve(match ? Number(match[1]) : 0);
        });
        socket.on('error', reject);
      });

    // Duplicate headers whose Node comma-joined string equals accessPin MUST return 401
    const dupVoicesStatus = await sendRawTcp(
      [
        'GET /api/voices HTTP/1.1',
        'Host: 127.0.0.1',
        'X-Boxing-Mate-Pin: 1234',
        'X-Boxing-Mate-Pin: 5678',
        'Connection: close',
        '',
        '',
      ].join('\r\n'),
    );
    expect(dupVoicesStatus).toBe(401);

    const dupVerifyStatus = await sendRawTcp(
      [
        'POST /api/auth/verify HTTP/1.1',
        'Host: 127.0.0.1',
        'X-Boxing-Mate-Pin: 1234',
        'X-Boxing-Mate-Pin: 5678',
        'Content-Length: 0',
        'Connection: close',
        '',
        '',
      ].join('\r\n'),
    );
    expect(dupVerifyStatus).toBe(401);

    // Mixed-case duplicate headers also return 401
    const dupMixedCaseStatus = await sendRawTcp(
      [
        'GET /api/voices HTTP/1.1',
        'Host: 127.0.0.1',
        'x-boxing-mate-pin: 1234',
        'X-BOXING-MATE-PIN: 5678',
        'Connection: close',
        '',
        '',
      ].join('\r\n'),
    );
    expect(dupMixedCaseStatus).toBe(401);

    // Single header with exact value still succeeds
    const singleVoices = await fetch(`${baseUrl}/api/voices`, {
      headers: { 'X-Boxing-Mate-Pin': '1234, 5678' },
    });
    expect(singleVoices.status).toBe(200);

    const singleVerify = await fetch(`${baseUrl}/api/auth/verify`, {
      method: 'POST',
      headers: { 'X-Boxing-Mate-Pin': '1234, 5678' },
    });
    expect(singleVerify.status).toBe(200);

    // Fallback when rawHeaders is absent (unit mock compatibility)
    expect(
      readPinHeader({ headers: { 'x-boxing-mate-pin': ' 9999 ' } } as unknown as http.IncomingMessage),
    ).toEqual({ present: true, duplicate: false, value: '9999' });
    expect(
      readPinHeader({ headers: { 'x-boxing-mate-pin': ['1', '2'] } } as unknown as http.IncomingMessage),
    ).toEqual({ present: true, duplicate: true, value: null });
    expect(
      readPinHeader({ headers: {} } as unknown as http.IncomingMessage),
    ).toEqual({ present: false, duplicate: false, value: null });
  });

  it('prevents in-flight POST /api/tts and prewarm from leaking deleted profile clips back into disk or LRU cache', async () => {
    const dataDir = await makeTempDir();
    const cache = new TtsAudioCache();

    // Deferred gate helper for deterministic race control (zero timer flakes)
    const makeDeferred = <T>() => {
      let resolve!: (val: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    // Repro A: POST /api/tts in-flight while DELETE /api/voices/:id executes
    const ttsEntered = makeDeferred<void>();
    const ttsRelease = makeDeferred<void>();
    const ttsRaceFetch: TtsFetchLike = async () => {
      ttsEntered.resolve();
      await ttsRelease.promise;
      const audio = Buffer.from('WAV:race-tts');
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'audio/wav' },
        arrayBuffer: async () =>
          audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength),
      };
    };

    const ttsServer = await startServer({
      config: {
        dataDir,
        localVoiceCloneUrl: 'http://127.0.0.1:8890/synthesize',
        llmProvider: 'none',
        ttsProvider: 'none',
      },
      ttsFetch: ttsRaceFetch,
      ttsCache: cache,
    });

    const createA = await fetch(`${ttsServer.baseUrl}/api/voices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Race A',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
      }),
    });
    const profileA = ((await createA.json()) as { voice: { id: string } }).voice.id;

    const inFlightTts = fetch(`${ttsServer.baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Race cue!',
        persona: 'custom',
        voiceProfileId: profileA,
      }),
    });

    await ttsEntered.promise;
    const delA = await fetch(`${ttsServer.baseUrl}/api/voices/${profileA}`, {
      method: 'DELETE',
    });
    expect(delA.status).toBe(200);

    ttsRelease.resolve();
    const ttsRes = await inFlightTts;
    expect(ttsRes.status).toBe(200);

    await expect(
      fs.stat(path.join(dataDir, 'tts-cache', profileA)),
    ).rejects.toThrow();
    expect(cache.size).toBe(0);
    expect(cache.bytesUsed).toBe(0);

    // Repro B: POST /api/voices/:id/prewarm paused on cue #2 while DELETE executes
    const prewarmCue2Entered = makeDeferred<void>();
    const prewarmCue2Release = makeDeferred<void>();
    let prewarmCall = 0;
    const prewarmRaceFetch: TtsFetchLike = async () => {
      prewarmCall += 1;
      if (prewarmCall === 2) {
        prewarmCue2Entered.resolve();
        await prewarmCue2Release.promise;
      }
      const audio = Buffer.from(`WAV:prewarm-${prewarmCall}`);
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'audio/wav' },
        arrayBuffer: async () =>
          audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength),
      };
    };

    const prewarmServer = await startServer({
      config: {
        dataDir,
        localVoiceCloneUrl: 'http://127.0.0.1:8890/synthesize',
        llmProvider: 'none',
        ttsProvider: 'none',
      },
      ttsFetch: prewarmRaceFetch,
      ttsCache: cache,
    });

    const createB = await fetch(`${prewarmServer.baseUrl}/api/voices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Race B',
        consent: true,
        mimeType: 'audio/wav',
        audioBase64: makeSampleBase64(),
      }),
    });
    const profileB = ((await createB.json()) as { voice: { id: string } }).voice.id;

    const inFlightPrewarm = fetch(
      `${prewarmServer.baseUrl}/api/voices/${profileB}/prewarm`,
      { method: 'POST' },
    );

    await prewarmCue2Entered.promise;
    const delB = await fetch(`${prewarmServer.baseUrl}/api/voices/${profileB}`, {
      method: 'DELETE',
    });
    expect(delB.status).toBe(200);

    prewarmCue2Release.resolve();
    const prewarmRes = await inFlightPrewarm;
    expect(prewarmRes.status).toBe(404);

    await expect(
      fs.stat(path.join(dataDir, 'tts-cache', profileB)),
    ).rejects.toThrow();
    expect(cache.size).toBe(0);
    expect(cache.bytesUsed).toBe(0);
  });

  it('returns 500 consistently on corrupt profiles.json across voices, tts, and prewarm routes', async () => {
    const dataDir = await makeTempDir();
    await fs.mkdir(path.join(dataDir, 'voices'), { recursive: true });
    await fs.writeFile(
      path.join(dataDir, 'voices', 'profiles.json'),
      '{not-valid-json',
      'utf8',
    );

    const { baseUrl } = await startServer({
      config: {
        dataDir,
        localVoiceCloneUrl: 'http://127.0.0.1:8890/synthesize',
        llmProvider: 'none',
        ttsProvider: 'none',
      },
    });

    expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/voices`)).status).toBe(500);
    expect(
      (
        await fetch(`${baseUrl}/api/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: 'Guard!',
            persona: 'custom',
            voiceProfileId: 'vp_0123456789abcdef',
          }),
        })
      ).status,
    ).toBe(500);
    expect(
      (
        await fetch(`${baseUrl}/api/voices/vp_0123456789abcdef/prewarm`, {
          method: 'POST',
        })
      ).status,
    ).toBe(500);
  });
});
