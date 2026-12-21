import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const VOICE_PROFILE_ID_RE = /^vp_[a-f0-9]{16}$/;
export const MAX_VOICE_PROFILES = 12;
export const MIN_VOICE_SAMPLE_BYTES = 1024;
export const MAX_VOICE_SAMPLE_BYTES = 10 * 1024 * 1024;
export const MAX_VOICE_NAME_LENGTH = 40;
export const MIN_VOICE_DURATION_SECONDS = 1;
export const MAX_VOICE_DURATION_SECONDS = 120;
export const MAX_DISK_CACHE_CLIPS_PER_PROFILE = 128;
export const MAX_DISK_CACHE_CLIP_BYTES = 5 * 1024 * 1024;
export const MAX_DISK_CACHE_TEXT_LENGTH = 160;

export type VoiceSampleExt = 'webm' | 'wav' | 'mp3' | 'm4a' | 'ogg';

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const SAFE_CACHE_HASH_RE = /^[a-f0-9]{64}$/;
const SAFE_AUDIO_MIME_RE = /^audio\/[a-z0-9][a-z0-9.+-]{0,63}$/;

const ALLOWED_SAMPLE_MIME_TO_EXT: Readonly<Record<string, VoiceSampleExt>> =
  Object.freeze({
    'audio/webm': 'webm',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/ogg': 'ogg',
  });

const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set([
  'webm',
  'wav',
  'mp3',
  'm4a',
  'ogg',
]);

export interface VoiceProfilePublic {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  createdAt: string;
  prewarmedCount: number;
}

interface StoredVoiceProfile extends VoiceProfilePublic {
  ext: VoiceSampleExt;
}

export interface CreateVoiceProfileInput {
  name: string;
  consent: true;
  mimeType: string;
  ext: VoiceSampleExt;
  audioBuffer: Buffer;
  durationSeconds: number | null;
}

export interface VoiceProfileWithSample {
  profile: VoiceProfilePublic;
  sampleBase64: string;
  sampleMimeType: string;
  sampleFileName: string;
}

export interface DiskCachedClip {
  audio: Buffer;
  contentType: string;
  provider: 'local';
}

interface DiskCacheMetadata {
  contentType: string;
  provider: 'local';
  textLength: number;
  sizeBytes: number;
  createdAt: string;
}

export class VoiceProfileLimitError extends Error {
  constructor(maxProfiles: number = MAX_VOICE_PROFILES) {
    super(`Maximum of ${maxProfiles} voice profiles reached.`);
    this.name = 'VoiceProfileLimitError';
  }
}

export class VoiceProfileNotFoundError extends Error {
  constructor(message = 'Voice profile not found.') {
    super(message);
    this.name = 'VoiceProfileNotFoundError';
  }
}

export class VoiceProfileStoreError extends Error {
  constructor(message = 'Voice profile store error.') {
    super(message);
    this.name = 'VoiceProfileStoreError';
  }
}

export function isValidVoiceProfileId(id: unknown): id is string {
  return typeof id === 'string' && VOICE_PROFILE_ID_RE.test(id);
}

export function hashCueText(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function normalizeSampleMimeType(
  raw: unknown,
): { mimeType: string; ext: VoiceSampleExt } | null {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
    return null;
  }
  const base = raw.split(';', 1)[0].trim().toLowerCase();
  if (base === '' || base.includes(',') || /\s/.test(base)) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_SAMPLE_MIME_TO_EXT, base)) {
    return null;
  }
  return { mimeType: base, ext: ALLOWED_SAMPLE_MIME_TO_EXT[base] };
}

function validateCacheContentType(raw: unknown): string | null {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
    return null;
  }
  const base = raw.split(';', 1)[0].trim().toLowerCase();
  if (
    base === '' ||
    base.includes(',') ||
    /\s/.test(base) ||
    base === 'audio/svg+xml'
  ) {
    return null;
  }
  if (base === 'application/octet-stream' || SAFE_AUDIO_MIME_RE.test(base)) {
    return base;
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function getOwn(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined;
}

function decodeStrictBase64(
  raw: unknown,
): { ok: true; buffer: Buffer } | { ok: false; status: 400 | 413; error: string } {
  if (typeof raw !== 'string' || raw.length === 0 || CONTROL_CHAR_RE.test(raw)) {
    return { ok: false, status: 400, error: 'audioBase64 must be a valid base64 string.' };
  }
  const maxBase64Chars = Math.ceil(MAX_VOICE_SAMPLE_BYTES / 3) * 4;
  if (raw.length > maxBase64Chars + 4) {
    return {
      ok: false,
      status: 413,
      error: `Voice sample exceeds ${MAX_VOICE_SAMPLE_BYTES} bytes.`,
    };
  }
  if (raw.length % 4 !== 0 || !STRICT_BASE64_RE.test(raw)) {
    return { ok: false, status: 400, error: 'audioBase64 contains invalid base64 characters.' };
  }
  const eqIndex = raw.indexOf('=');
  if (eqIndex !== -1 && eqIndex < raw.length - 2) {
    return { ok: false, status: 400, error: 'audioBase64 has invalid padding.' };
  }

  const buffer = Buffer.from(raw, 'base64');
  if (buffer.byteLength > MAX_VOICE_SAMPLE_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `Voice sample exceeds ${MAX_VOICE_SAMPLE_BYTES} bytes.`,
    };
  }
  if (buffer.byteLength < MIN_VOICE_SAMPLE_BYTES) {
    return {
      ok: false,
      status: 400,
      error: `Voice sample must be at least ${MIN_VOICE_SAMPLE_BYTES} bytes.`,
    };
  }
  return { ok: true, buffer };
}

export function validateCreateVoiceProfilePayload(
  payload: unknown,
):
  | { ok: true; value: CreateVoiceProfileInput }
  | { ok: false; status: 400 | 413; error: string } {
  if (!isPlainRecord(payload)) {
    return { ok: false, status: 400, error: 'Request body must be a JSON object.' };
  }

  const rawName = getOwn(payload, 'name');
  if (typeof rawName !== 'string' || CONTROL_CHAR_RE.test(rawName)) {
    return { ok: false, status: 400, error: 'Invalid voice profile name.' };
  }
  const name = rawName.trim();
  if (name.length < 1 || name.length > MAX_VOICE_NAME_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `Voice profile name must be between 1 and ${MAX_VOICE_NAME_LENGTH} characters.`,
    };
  }

  const consent = getOwn(payload, 'consent');
  if (consent !== true) {
    return {
      ok: false,
      status: 400,
      error: 'Explicit voice recording consent (consent: true) is required.',
    };
  }

  const mimeInfo = normalizeSampleMimeType(getOwn(payload, 'mimeType'));
  if (!mimeInfo) {
    return {
      ok: false,
      status: 400,
      error: 'Unsupported or invalid audio mimeType.',
    };
  }

  const decoded = decodeStrictBase64(getOwn(payload, 'audioBase64'));
  if (!decoded.ok) {
    return decoded;
  }

  const rawDuration = getOwn(payload, 'durationSeconds');
  let durationSeconds: number | null = null;
  if (rawDuration !== undefined) {
    if (
      typeof rawDuration !== 'number' ||
      !Number.isFinite(rawDuration) ||
      rawDuration < MIN_VOICE_DURATION_SECONDS ||
      rawDuration > MAX_VOICE_DURATION_SECONDS
    ) {
      return {
        ok: false,
        status: 400,
        error: `durationSeconds must be a finite number between ${MIN_VOICE_DURATION_SECONDS} and ${MAX_VOICE_DURATION_SECONDS}.`,
      };
    }
    durationSeconds = rawDuration;
  }

  return {
    ok: true,
    value: {
      name,
      consent: true,
      mimeType: mimeInfo.mimeType,
      ext: mimeInfo.ext,
      audioBuffer: decoded.buffer,
      durationSeconds,
    },
  };
}

function toPublicProfile(record: StoredVoiceProfile): VoiceProfilePublic {
  return {
    id: record.id,
    name: record.name,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    durationSeconds: record.durationSeconds,
    createdAt: record.createdAt,
    prewarmedCount: record.prewarmedCount,
  };
}

function parseStoredProfile(raw: unknown): StoredVoiceProfile | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const id = getOwn(raw, 'id');
  const name = getOwn(raw, 'name');
  const mimeType = getOwn(raw, 'mimeType');
  const ext = getOwn(raw, 'ext');
  const sizeBytes = getOwn(raw, 'sizeBytes');
  const durationSeconds = getOwn(raw, 'durationSeconds');
  const createdAt = getOwn(raw, 'createdAt');
  const prewarmedCount = getOwn(raw, 'prewarmedCount');

  if (
    !isValidVoiceProfileId(id) ||
    typeof name !== 'string' ||
    name.trim().length < 1 ||
    name.length > MAX_VOICE_NAME_LENGTH ||
    CONTROL_CHAR_RE.test(name) ||
    typeof mimeType !== 'string' ||
    !normalizeSampleMimeType(mimeType) ||
    typeof ext !== 'string' ||
    !ALLOWED_EXTENSIONS.has(ext) ||
    typeof sizeBytes !== 'number' ||
    !Number.isInteger(sizeBytes) ||
    sizeBytes < MIN_VOICE_SAMPLE_BYTES ||
    sizeBytes > MAX_VOICE_SAMPLE_BYTES ||
    (durationSeconds !== null &&
      (typeof durationSeconds !== 'number' ||
        !Number.isFinite(durationSeconds) ||
        durationSeconds < MIN_VOICE_DURATION_SECONDS ||
        durationSeconds > MAX_VOICE_DURATION_SECONDS)) ||
    typeof createdAt !== 'string' ||
    CONTROL_CHAR_RE.test(createdAt) ||
    typeof prewarmedCount !== 'number' ||
    !Number.isInteger(prewarmedCount) ||
    prewarmedCount < 0
  ) {
    return null;
  }

  return {
    id,
    name,
    mimeType,
    ext: ext as VoiceSampleExt,
    sizeBytes,
    durationSeconds,
    createdAt,
    prewarmedCount,
  };
}

function isInsideRoot(targetPath: string, rootPath: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootPath);
  return (
    resolvedTarget === resolvedRoot ||
    resolvedTarget.startsWith(resolvedRoot + path.sep)
  );
}

async function atomicWriteFile(
  targetPath: string,
  data: Buffer | string,
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export interface VoiceProfileStoreOptions {
  dataDir: string;
  now?: () => Date;
}

/**
 * Persistent filesystem store for voice profiles (`<dataDir>/voices/`) and
 * bounded cloned-cue audio cache (`<dataDir>/tts-cache/<profileId>/`).
 * All mutating operations are serialized via an in-process write queue and
 * use atomic temp-file + `rename` writes so concurrent requests never corrupt state.
 */
export class VoiceProfileStore {
  readonly dataDir: string;
  readonly voicesDir: string;
  readonly profilesFile: string;
  readonly ttsCacheDir: string;
  private readonly now: () => Date;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(options: VoiceProfileStoreOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.voicesDir = path.join(this.dataDir, 'voices');
    this.profilesFile = path.join(this.voicesDir, 'profiles.json');
    this.ttsCacheDir = path.join(this.dataDir, 'tts-cache');
    this.now = options.now ?? (() => new Date());
  }

  private runSerialized<T>(work: () => Promise<T>): Promise<T> {
    const resultPromise = this.writeQueue.then(work, work);
    this.writeQueue = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }

  private resolveProfileDir(id: string): string {
    if (!isValidVoiceProfileId(id)) {
      throw new Error('Invalid voice profile ID.');
    }
    const dir = path.resolve(this.voicesDir, id);
    if (!isInsideRoot(dir, this.voicesDir) || dir === this.voicesDir) {
      throw new Error('Resolved voice profile path escapes voices root.');
    }
    return dir;
  }

  private resolveProfileCacheDir(id: string): string {
    if (!isValidVoiceProfileId(id)) {
      throw new Error('Invalid voice profile ID.');
    }
    const dir = path.resolve(this.ttsCacheDir, id);
    if (!isInsideRoot(dir, this.ttsCacheDir) || dir === this.ttsCacheDir) {
      throw new Error('Resolved cache path escapes tts-cache root.');
    }
    return dir;
  }

  private async readStoredProfiles(): Promise<StoredVoiceProfile[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.profilesFile, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return [];
      }
      throw new VoiceProfileStoreError('Unable to read voice profile metadata.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new VoiceProfileStoreError('profiles.json is corrupted: invalid JSON.');
    }
    if (!Array.isArray(parsed)) {
      throw new VoiceProfileStoreError(
        'profiles.json is corrupted: expected an array.',
      );
    }
    const valid: StoredVoiceProfile[] = [];
    for (const item of parsed) {
      const profile = parseStoredProfile(item);
      if (profile) {
        valid.push(profile);
      }
    }
    return valid;
  }

  private async writeStoredProfiles(
    profiles: StoredVoiceProfile[],
  ): Promise<void> {
    await atomicWriteFile(
      this.profilesFile,
      `${JSON.stringify(profiles, null, 2)}\n`,
    );
  }

  async listProfiles(): Promise<VoiceProfilePublic[]> {
    const profiles = await this.readStoredProfiles();
    return profiles.map(toPublicProfile);
  }

  async createProfile(
    input: CreateVoiceProfileInput,
  ): Promise<VoiceProfilePublic> {
    return this.runSerialized(async () => {
      const profiles = await this.readStoredProfiles();
      if (profiles.length >= MAX_VOICE_PROFILES) {
        throw new VoiceProfileLimitError(MAX_VOICE_PROFILES);
      }

      const existingIds = new Set(profiles.map((p) => p.id));
      let id = `vp_${crypto.randomBytes(8).toString('hex')}`;
      while (existingIds.has(id)) {
        id = `vp_${crypto.randomBytes(8).toString('hex')}`;
      }

      const profileDir = this.resolveProfileDir(id);
      const sampleFile = path.join(profileDir, `sample.${input.ext}`);
      await atomicWriteFile(sampleFile, input.audioBuffer);

      const record: StoredVoiceProfile = {
        id,
        name: input.name,
        mimeType: input.mimeType,
        ext: input.ext,
        sizeBytes: input.audioBuffer.byteLength,
        durationSeconds: input.durationSeconds,
        createdAt: this.now().toISOString(),
        prewarmedCount: 0,
      };

      profiles.push(record);
      try {
        await this.writeStoredProfiles(profiles);
      } catch (err) {
        await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
        throw err;
      }

      return toPublicProfile(record);
    });
  }

  async getProfileWithSample(
    id: string,
  ): Promise<VoiceProfileWithSample | null> {
    if (!isValidVoiceProfileId(id)) {
      return null;
    }
    const profiles = await this.readStoredProfiles();
    const record = profiles.find((p) => p.id === id);
    if (!record) {
      return null;
    }

    const profileDir = this.resolveProfileDir(record.id);
    const sampleFileName = `sample.${record.ext}`;
    const samplePath = path.join(profileDir, sampleFileName);
    if (!isInsideRoot(samplePath, profileDir)) {
      return null;
    }

    let sampleBuffer: Buffer;
    try {
      sampleBuffer = await fs.readFile(samplePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return null;
      }
      throw err;
    }

    if (
      sampleBuffer.byteLength < MIN_VOICE_SAMPLE_BYTES ||
      sampleBuffer.byteLength > MAX_VOICE_SAMPLE_BYTES
    ) {
      return null;
    }

    return {
      profile: toPublicProfile(record),
      sampleBase64: sampleBuffer.toString('base64'),
      sampleMimeType: record.mimeType,
      sampleFileName,
    };
  }

  async deleteProfile(id: string): Promise<boolean> {
    if (!isValidVoiceProfileId(id)) {
      return false;
    }
    return this.runSerialized(async () => {
      const profiles = await this.readStoredProfiles();
      const idx = profiles.findIndex((p) => p.id === id);
      if (idx === -1) {
        return false;
      }
      profiles.splice(idx, 1);
      await this.writeStoredProfiles(profiles);

      const profileDir = this.resolveProfileDir(id);
      const cacheDir = this.resolveProfileCacheDir(id);
      await fs.rm(profileDir, { recursive: true, force: true });
      await fs.rm(cacheDir, { recursive: true, force: true });
      return true;
    });
  }

  async updatePrewarmedCount(
    id: string,
    count: number,
  ): Promise<VoiceProfilePublic | null> {
    if (!isValidVoiceProfileId(id)) {
      return null;
    }
    const safeCount =
      Number.isInteger(count) && count >= 0
        ? Math.min(count, MAX_DISK_CACHE_CLIPS_PER_PROFILE)
        : 0;
    return this.runSerialized(async () => {
      const profiles = await this.readStoredProfiles();
      const record = profiles.find((p) => p.id === id);
      if (!record) {
        return null;
      }
      record.prewarmedCount = safeCount;
      await this.writeStoredProfiles(profiles);
      return toPublicProfile(record);
    });
  }

  async readCachedClip(
    profileId: string,
    text: string,
  ): Promise<DiskCachedClip | null> {
    if (
      !isValidVoiceProfileId(profileId) ||
      text.length === 0 ||
      text.length > MAX_DISK_CACHE_TEXT_LENGTH
    ) {
      return null;
    }
    const hash = hashCueText(text);
    if (!SAFE_CACHE_HASH_RE.test(hash)) {
      return null;
    }

    const cacheDir = this.resolveProfileCacheDir(profileId);
    const metaPath = path.join(cacheDir, `${hash}.json`);
    const binPath = path.join(cacheDir, `${hash}.bin`);
    if (
      !isInsideRoot(metaPath, cacheDir) ||
      !isInsideRoot(binPath, cacheDir)
    ) {
      return null;
    }

    let rawMeta: string;
    try {
      rawMeta = await fs.readFile(metaPath, 'utf8');
    } catch {
      return null;
    }

    let meta: unknown;
    try {
      meta = JSON.parse(rawMeta);
    } catch {
      return null;
    }
    if (!isPlainRecord(meta)) {
      return null;
    }

    const contentType = validateCacheContentType(getOwn(meta, 'contentType'));
    const sizeBytes = getOwn(meta, 'sizeBytes');
    if (
      !contentType ||
      typeof sizeBytes !== 'number' ||
      !Number.isInteger(sizeBytes) ||
      sizeBytes <= 0 ||
      sizeBytes > MAX_DISK_CACHE_CLIP_BYTES
    ) {
      return null;
    }

    let audio: Buffer;
    try {
      audio = await fs.readFile(binPath);
    } catch {
      return null;
    }
    if (
      audio.byteLength <= 0 ||
      audio.byteLength > MAX_DISK_CACHE_CLIP_BYTES ||
      audio.byteLength !== sizeBytes
    ) {
      return null;
    }

    return {
      audio,
      contentType,
      provider: 'local',
    };
  }

  async writeCachedClip(
    profileId: string,
    text: string,
    audio: Buffer,
    contentType: string,
  ): Promise<boolean> {
    if (
      !isValidVoiceProfileId(profileId) ||
      text.length === 0 ||
      text.length > MAX_DISK_CACHE_TEXT_LENGTH ||
      audio.byteLength <= 0 ||
      audio.byteLength > MAX_DISK_CACHE_CLIP_BYTES
    ) {
      return false;
    }
    const cleanContentType = validateCacheContentType(contentType);
    if (!cleanContentType) {
      return false;
    }
    const hash = hashCueText(text);

    return this.runSerialized(async () => {
      // Ensure profile was not deleted concurrently before writing cache files.
      const profiles = await this.readStoredProfiles();
      if (!profiles.some((p) => p.id === profileId)) {
        return false;
      }

      const cacheDir = this.resolveProfileCacheDir(profileId);
      await fs.mkdir(cacheDir, { recursive: true });

      const binPath = path.join(cacheDir, `${hash}.bin`);
      const metaPath = path.join(cacheDir, `${hash}.json`);

      const alreadyExists = await fs
        .access(metaPath)
        .then(() => true)
        .catch(() => false);

      if (!alreadyExists) {
        await this.evictOldClipsIfNeeded(cacheDir);
      }

      const metadata: DiskCacheMetadata = {
        contentType: cleanContentType,
        provider: 'local',
        textLength: text.length,
        sizeBytes: audio.byteLength,
        createdAt: this.now().toISOString(),
      };

      await atomicWriteFile(binPath, audio);
      await atomicWriteFile(metaPath, `${JSON.stringify(metadata)}\n`);
      return true;
    });
  }

  private async evictOldClipsIfNeeded(cacheDir: string): Promise<void> {
    let dirEntries: string[];
    try {
      dirEntries = await fs.readdir(cacheDir);
    } catch {
      return;
    }

    const metaFiles = dirEntries.filter(
      (name) => name.endsWith('.json') && SAFE_CACHE_HASH_RE.test(name.slice(0, -5)),
    );
    if (metaFiles.length < MAX_DISK_CACHE_CLIPS_PER_PROFILE) {
      return;
    }

    const stamped: Array<{ hash: string; timestampMs: number }> = [];
    for (const file of metaFiles) {
      const hash = file.slice(0, -5);
      const fullMetaPath = path.join(cacheDir, file);
      let timestampMs = 0;
      try {
        const parsed = JSON.parse(await fs.readFile(fullMetaPath, 'utf8')) as unknown;
        if (isPlainRecord(parsed) && typeof getOwn(parsed, 'createdAt') === 'string') {
          const parsedMs = Date.parse(getOwn(parsed, 'createdAt') as string);
          if (Number.isFinite(parsedMs)) {
            timestampMs = parsedMs;
          }
        }
        if (timestampMs === 0) {
          const stat = await fs.stat(fullMetaPath);
          timestampMs = stat.mtimeMs;
        }
      } catch {
        timestampMs = 0;
      }
      stamped.push({ hash, timestampMs });
    }

    stamped.sort((a, b) => a.timestampMs - b.timestampMs || a.hash.localeCompare(b.hash));
    const toRemove = stamped.length - MAX_DISK_CACHE_CLIPS_PER_PROFILE + 1;
    for (let i = 0; i < toRemove; i += 1) {
      const { hash } = stamped[i];
      await fs.unlink(path.join(cacheDir, `${hash}.json`)).catch(() => {});
      await fs.unlink(path.join(cacheDir, `${hash}.bin`)).catch(() => {});
    }
  }
}
