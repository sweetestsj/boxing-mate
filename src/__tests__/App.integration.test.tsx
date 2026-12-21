import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { VoiceAdminPage } from '../components/VoiceAdminPage';
import { VoiceStudioModal } from '../components/VoiceStudioModal';
import { PIN_STORAGE_KEY, SETTINGS_STORAGE_KEY } from '../core/settings';
import type { SummaryAdapter, VoiceAdapter } from '../core/types';
import { PoseTracker } from '../runtime/poseTracker';
import { RoundRecorder, type MediaRecorderLike } from '../runtime/recorder';
import { VoiceSampleRecorder } from '../runtime/voiceRecorder';
import { WebAudioBell } from '../runtime/webAudioBell';

function createStubCanvas2dContext(): CanvasRenderingContext2D {
  return {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
  } as unknown as CanvasRenderingContext2D;
}

describe('Boxing Mate Vertical Slice Integration', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubEnv('BASE_URL', '/boxingmate/');
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => createStubCanvas2dContext(),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('runs complete Demo Mode vertical slice using real core engine, unlocks audio/speech on Start Round, pauses/resumes, ends round, renders SummaryModal, and resets on Next Round', async () => {
    const spokenTexts: string[] = [];
    let voiceUnlocked = false;
    let voiceStopped = 0;

    const fakeVoice: VoiceAdapter = {
      id: 'test-voice',
      isSupported: () => true,
      unlock() {
        voiceUnlocked = true;
      },
      async speak(text) {
        spokenTexts.push(text);
      },
      stop() {
        voiceStopped += 1;
      },
    };

    const bell = new WebAudioBell({ createAudioContext: () => null });
    const bellUnlockSpy = vi.spyOn(bell, 'unlock');
    const bellStartSpy = vi.spyOn(bell, 'ringRoundStart');
    const bellEndSpy = vi.spyOn(bell, 'ringRoundEnd');

    render(<App voiceAdapterFactory={() => fakeVoice} bell={bell} />);

    // Flush camera availability effect in jsdom -> shows Switch to Demo Mode fallback
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    const switchToDemoBtn = screen.getByRole('button', {
      name: 'Switch to Demo Mode',
    });
    fireEvent.click(switchToDemoBtn);
    expect(screen.getByRole('tab', { name: 'Demo' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Select 1:00 duration preset and verify persisted clock
    fireEvent.click(screen.getByRole('button', { name: '1:00' }));
    expect(screen.getByLabelText('Round timer')).toHaveTextContent('01:00');
    expect(screen.getByLabelText('Selected round length')).toHaveTextContent(
      '1:00',
    );
    expect(
      JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')
        .roundDurationSeconds,
    ).toBe(60);

    // Select Old-School Cornerman persona
    fireEvent.change(screen.getByLabelText('Voice Coach'), {
      target: { value: 'old_school_cornerman' },
    });

    // Start Round -> synchronous audio & speech unlock + 3s HANDS UP countdown
    fireEvent.click(screen.getByRole('button', { name: 'Start Round' }));
    expect(bellUnlockSpy).toHaveBeenCalledTimes(1);
    expect(voiceUnlocked).toBe(true);
    expect(screen.getByText('HANDS UP')).toBeInTheDocument();

    // Advance past 3s countdown into active round
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(bellStartSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('ACTIVE')).toBeInTheDocument();
    expect(screen.getByLabelText('Footwork status')).toHaveTextContent('BASE OK');

    // Advance into Demo Mode crossed-feet window (2.25s..3.05s) -> HUD shows FEET CROSSED
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2800);
    });
    expect(screen.getByLabelText('Footwork status')).toHaveTextContent(
      'FEET CROSSED',
    );

    // Advance past 9.5 seconds total of active Demo Mode choreography -> base recovers + punches + guard drop cue!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6700);
    });
    expect(screen.getByLabelText('Footwork status')).toHaveTextContent('BASE OK');

    const telemetryContainer = screen.getByLabelText('Live telemetry');
    expect(telemetryContainer).not.toHaveTextContent('Punches0');
    expect(spokenTexts.length).toBeGreaterThanOrEqual(2);

    // Pause and verify active state pauses cleanly, then Resume
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
    const clockWhenPaused = screen.getByLabelText('Round timer').textContent;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByLabelText('Round timer').textContent).toBe(
      clockWhenPaused,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(screen.getByText('ACTIVE')).toBeInTheDocument();

    // End Round early -> rings end bell, silences any in-flight mid-round cue, renders silent text-only SummaryModal
    const spokenBeforeEnd = spokenTexts.length;
    const stoppedBeforeEnd = voiceStopped;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'End Round' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(bellEndSpy).toHaveBeenCalledTimes(1);
    expect(voiceStopped).toBeGreaterThan(stoppedBeforeEnd);
    expect(spokenTexts).toHaveLength(spokenBeforeEnd);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('Cornerman Breakdown')).toBeInTheDocument();
    const scorecardEl = screen.getByLabelText('Round scorecard');
    expect(scorecardEl).toBeInTheDocument();
    expect(scorecardEl).toHaveTextContent('Footwork');
    expect(scorecardEl).toHaveTextContent('Orthodox');
    expect(scorecardEl).toHaveTextContent('% balance');
    expect(screen.getByText('What Worked')).toBeInTheDocument();
    expect(screen.getByText('Next Round Focus')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Replay Breakdown' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Stop Audio' }),
    ).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('Time, kid!');

    // Next Round resets cleanly back to idle
    fireEvent.click(screen.getByRole('button', { name: 'Next Round' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Round timer')).toHaveTextContent('01:00');
    expect(screen.getByLabelText('Footwork status')).toHaveTextContent(
      'FEET OUT OF FRAME',
    );
    expect(
      screen.getByRole('button', { name: 'Start Round' }),
    ).toBeInTheDocument();
    expect(voiceStopped).toBeGreaterThanOrEqual(2);
  });

  it('cancels cleanly back to idle when cancelling during 3s countdown without opening SummaryModal', () => {
    render(<App />);

    fireEvent.click(screen.getByRole('tab', { name: 'Demo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Round' }));
    expect(screen.getByText('HANDS UP')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('HANDS UP')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Start Round' }),
    ).toBeInTheDocument();
  });

  it('supports Replay Mode file upload and revokes ObjectURLs on replacement and unmount', () => {
    let urlSeq = 0;
    const createSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => `blob:replay-${++urlSeq}`);
    const revokeSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});

    const { unmount } = render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: 'Replay' }));

    const fileInput = screen.getByLabelText('Upload round video');
    const file1 = new File(['vid1'], 'sparring-1.mp4', { type: 'video/mp4' });
    fireEvent.change(fileInput, { target: { files: [file1] } });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Loaded: sparring-1.mp4')).toBeInTheDocument();

    const file2 = new File(['vid2'], 'sparring-2.mp4', { type: 'video/mp4' });
    const replaceInput = screen.getByLabelText('Upload round video');
    fireEvent.change(replaceInput, { target: { files: [file2] } });

    expect(revokeSpy).toHaveBeenCalledWith('blob:replay-1');
    expect(screen.getByText('Loaded: sparring-2.mp4')).toBeInTheDocument();

    unmount();
    expect(revokeSpy).toHaveBeenCalledWith('blob:replay-2');
  });

  it('clears video.srcObject on Camera -> Replay switch and handles undefined video.play() safely', async () => {
    const createSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => 'blob:replay-video');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    // Simulate jsdom default where play() returns undefined
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(
      () => undefined as unknown as Promise<void>,
    );

    let trackStopped = false;
    const fakeStream = {
      getTracks: () => [
        {
          stop() {
            trackStopped = true;
          },
        },
      ],
    } as unknown as MediaStream;

    const originalMediaDevices = Object.getOwnPropertyDescriptor(
      navigator,
      'mediaDevices',
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream),
      },
    });

    const poseTracker = new PoseTracker({
      createLandmarker: async () => ({
        detectForVideo: () => ({
          landmarks: [],
          worldLandmarks: [],
          close() {},
        }),
        close() {},
      }),
    });
    const initSpy = vi.spyOn(poseTracker, 'init');

    try {
      const { container } = render(<App poseTracker={poseTracker} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      const video = container.querySelector('video') as HTMLVideoElement;
      expect(video.srcObject).toBe(fakeStream);
      // play() returning undefined must NOT abort camera effect before poseTracker.init()
      expect(initSpy).toHaveBeenCalledTimes(1);

      // Switch Camera -> Replay and upload a video clip
      fireEvent.click(screen.getByRole('tab', { name: 'Replay' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(trackStopped).toBe(true);
      expect(video.srcObject).toBeNull();

      const fileInput = screen.getByLabelText('Upload round video');
      const file = new File(['vid'], 'bag-work.mp4', { type: 'video/mp4' });
      fireEvent.change(fileInput, { target: { files: [file] } });

      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(video.getAttribute('src')).toBe('blob:replay-video');
      expect(video.srcObject).toBeNull();
    } finally {
      if (originalMediaDevices) {
        Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
      } else {
        delete (navigator as unknown as Record<string, unknown>).mediaDevices;
      }
    }
  });

  it('silences in-flight cues on natural 0:00 round end without calling voice.speak() for summary and falls back cleanly if SummaryAdapter rejects', async () => {
    const spokenTexts: string[] = [];
    let voiceStops = 0;
    const fakeVoice: VoiceAdapter = {
      id: 'natural-end-voice',
      isSupported: () => true,
      unlock() {},
      async speak(text) {
        spokenTexts.push(text);
      },
      stop() {
        voiceStops += 1;
      },
    };

    const failingSummaryAdapter: SummaryAdapter = {
      id: 'broken-llm',
      async generateSummary() {
        throw new Error('Backend 500');
      },
    };

    render(
      <App
        voiceAdapterFactory={() => fakeVoice}
        summaryAdapter={failingSummaryAdapter}
      />,
    );

    // Select minimum 0:10 round length so natural 0:00 expiration completes cleanly
    fireEvent.change(screen.getByLabelText('Round minutes'), {
      target: { value: '0' },
    });
    fireEvent.change(screen.getByLabelText('Round seconds'), {
      target: { value: '10' },
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Demo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Round' }));

    // Advance through 3s countdown + 9.5s active (triggers mid-round cues)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_500);
    });
    expect(screen.getByText('ACTIVE')).toBeInTheDocument();
    const midRoundCueCount = spokenTexts.length;
    expect(midRoundCueCount).toBeGreaterThanOrEqual(1);
    const stopsBeforeNaturalEnd = voiceStops;

    // Advance past 0:00 natural round end -> voice.stop() called, voice.speak() NOT called for summary!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(voiceStops).toBeGreaterThan(stopsBeforeNaturalEnd);
    expect(spokenTexts).toHaveLength(midRoundCueCount);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('What Worked')).toBeInTheDocument();
    expect(screen.getByText('Next Round Focus')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Stop Audio' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Replay Breakdown' }),
    ).not.toBeInTheDocument();
  });

  it('revokes recorded Blob URL if mode changes while recorder.stop() is pending in finalizeRound', async () => {
    let resolveRecorderStop: ((url: string | null) => void) | null = null;
    const revokedUrls: string[] = [];

    const mockRecorder = new RoundRecorder({
      urlApi: {
        createObjectURL: () => 'blob:leaked-check',
        revokeObjectURL: (url) => revokedUrls.push(url),
      },
    });
    vi.spyOn(mockRecorder, 'stop').mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveRecorderStop = resolve;
        }),
    );
    const recorderRevokeSpy = vi.spyOn(mockRecorder, 'revoke');
    const urlRevokeSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});

    render(<App recorder={mockRecorder} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Demo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Round' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });

    // Click End Round -> finalizeRound awaits mockRecorder.stop()
    fireEvent.click(screen.getByRole('button', { name: 'End Round' }));

    // User switches to Replay mode before recorder.stop() settles
    fireEvent.click(screen.getByRole('tab', { name: 'Replay' }));

    await act(async () => {
      resolveRecorderStop?.('blob:late-recording');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(recorderRevokeSpy).toHaveBeenCalled();
    expect(urlRevokeSpy).toHaveBeenCalledWith('blob:late-recording');
  });

  it('defaults summaryAdapter to POST /boxingmate/api/summary and renders LLM cornerman summary when backend responds', async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/boxingmate/api/health') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            port: 5852,
            basePath: '/boxingmate',
            llm: { configured: true, provider: 'gemini' },
            tts: { configured: true, provider: 'local' },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          headline: 'Server LLM Cornerman Breakdown',
          spokenText:
            'Crisp shadowboxing round. Keep snapping that jab and tucking your chin on exits.',
          strengths: ['Active jab tempo'],
          improvements: ['Tighten right hand return'],
          scorecard: { totalPunches: 9999, grade: 'A' },
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    const voiceCard = screen.getByLabelText('Voice quality status');
    expect(voiceCard).toHaveTextContent('HD Local Voice (Mac mini)');
    expect(voiceCard).toHaveTextContent('Round Breakdown: AI Cornerman (Gemini)');

    fireEvent.click(screen.getByRole('tab', { name: 'Demo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Round' }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5200);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'End Round' }));
      await vi.advanceTimersByTimeAsync(1);
    });

    const summaryCalls = fetchMock.mock.calls.filter(
      (call) => call[0] === '/boxingmate/api/summary',
    );
    expect(summaryCalls).toHaveLength(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(
      screen.getByText('Server LLM Cornerman Breakdown'),
    ).toBeInTheDocument();
    expect(screen.getByText('Active jab tempo')).toBeInTheDocument();
    expect(screen.getByText('Tighten right hand return')).toBeInTheDocument();
    expect(
      screen.queryByText(
        'Crisp shadowboxing round. Keep snapping that jab and tucking your chin on exits.',
      ),
    ).not.toBeInTheDocument();
  });

  it('always posts round summaries to /boxingmate/api/summary even when customVoiceEndpoint is configured in settings', async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        roundDurationSeconds: 60,
        voicePersona: 'default_male',
        customVoiceEndpoint: 'https://tts.example.com/speak',
        demoMode: true,
        voiceEnabled: false,
      }),
    );

    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/boxingmate/api/health') {
        return { ok: false, status: 503, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          headline: 'Canonical Summary Endpoint Used',
          spokenText: 'Round finished cleanly.',
          strengths: ['Consistent jab'],
          improvements: ['Tighten guard'],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Round' }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'End Round' }));
      await vi.advanceTimersByTimeAsync(1);
    });

    const postCalls = fetchMock.mock.calls.filter(
      (call) => call[0] !== '/boxingmate/api/health',
    );
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0][0]).toBe('/boxingmate/api/summary');
    expect(postCalls[0][0]).not.toBe('https://tts.example.com/speak');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('renders plain-English voice quality status card, collapses Advanced Audio by default, persists Voice Engine Override & Custom Endpoint, and unlocks + speaks on Test Voice', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('Offline'));
    vi.stubGlobal('fetch', fetchMock);

    let unlocked = 0;
    const spokenCalls: Array<{ text: string; persona?: string }> = [];
    const customAdapter: VoiceAdapter = {
      id: 'injected-voice',
      isSupported: () => true,
      unlock() {
        unlocked += 1;
      },
      async speak(text, opts) {
        spokenCalls.push({ text, persona: opts?.persona });
      },
      stop() {},
    };

    render(<App voiceAdapter={customAdapter} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    const statusCard = screen.getByLabelText('Voice quality status');
    expect(statusCard).toHaveTextContent('Basic Phone Voice');
    expect(statusCard).toHaveTextContent('Kokoro TTS');

    // Advanced Audio starts collapsed by default and opens on click
    const advancedDetails = screen
      .getByText('Advanced Audio')
      .closest('details') as HTMLDetailsElement;
    expect(advancedDetails.open).toBe(false);
    fireEvent.click(screen.getByText('Advanced Audio'));
    expect(advancedDetails.open).toBe(true);

    const backendSelect = screen.getByLabelText('Voice Engine Override');
    expect(backendSelect).toHaveValue('auto');

    fireEvent.change(backendSelect, { target: { value: 'custom' } });
    expect(backendSelect).toHaveValue('custom');

    const endpointInput = screen.getByLabelText('Custom TTS Endpoint');
    fireEvent.change(endpointInput, {
      target: { value: 'javascript:alert(1)' },
    });
    expect(
      screen.getByText('Use https://, http://, or a relative /api/tts path.'),
    ).toBeInTheDocument();

    fireEvent.change(endpointInput, {
      target: { value: 'https://voice.example.com/tts' },
    });
    expect(
      JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}'),
    ).toMatchObject({
      voiceBackend: 'custom',
      customVoiceEndpoint: 'https://voice.example.com/tts',
    });

    fireEvent.change(screen.getByLabelText('Voice Coach'), {
      target: { value: 'old_school_cornerman' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Test Voice' }));

    expect(unlocked).toBe(1);
    expect(spokenCalls).toHaveLength(1);
    expect(spokenCalls[0].persona).toBe('old_school_cornerman');
    expect(spokenCalls[0].text.toLowerCase()).toContain('cooking');
  });

  it('routes Auto default persona to /boxingmate/api/tts, Auto + Custom Voice persona to Custom TTS Endpoint, and hides endpoint input in Browser Only mode', async () => {
    const ttsCalls: string[] = [];
    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/boxingmate/api/health') {
        return { ok: false, status: 503, json: async () => ({}) };
      }
      ttsCalls.push(input);
      // Reject so HybridVoiceAdapter cleanly falls back without needing Web Audio decodeAudioData in jsdom
      return { ok: false, status: 503, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    // Default Auto + Championship Hype hides Custom TTS Endpoint and routes Test Voice to /boxingmate/api/tts
    expect(screen.getByLabelText('Voice Engine Override')).toHaveValue('auto');
    expect(
      screen.queryByLabelText('Custom TTS Endpoint'),
    ).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Test Voice' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(ttsCalls).toEqual(['/boxingmate/api/tts']);

    // Selecting Custom Voice while in Auto reveals Advanced Audio + Custom TTS Endpoint and routes Test Voice there
    fireEvent.change(screen.getByLabelText('Voice Coach'), {
      target: { value: 'custom' },
    });
    const endpointInput = screen.getByLabelText('Custom TTS Endpoint');
    fireEvent.change(endpointInput, {
      target: { value: 'https://my-tts.example.com/speak' },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Test Voice' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(ttsCalls).toEqual([
      '/boxingmate/api/tts',
      'https://my-tts.example.com/speak',
    ]);

    // Switching Voice Engine Override to Browser Only hides Custom TTS Endpoint even with Custom Voice selected and skips HTTP
    fireEvent.change(screen.getByLabelText('Voice Engine Override'), {
      target: { value: 'browser' },
    });
    expect(
      screen.queryByLabelText('Custom TTS Endpoint'),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Voice quality status')).toHaveTextContent(
      'Basic Phone Voice (Browser Only)',
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Test Voice' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(ttsCalls).toEqual([
      '/boxingmate/api/tts',
      'https://my-tts.example.com/speak',
    ]);
  });

  it('supports custom Min/Sec round timer selection, clamps into 0:10..10:00, lists all 7 personas, and reflects ElevenLabs/OpenAI HD voice status', async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/boxingmate/api/health') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            port: 5852,
            basePath: '/boxingmate',
            llm: { configured: true, provider: 'openai' },
            tts: { configured: true, provider: 'elevenlabs' },
          }),
        };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(screen.getByLabelText('Voice quality status')).toHaveTextContent(
      'HD Coach Voice (ElevenLabs)',
    );
    expect(screen.getByLabelText('Voice quality status')).toHaveTextContent(
      'Round Breakdown: AI Cornerman (OpenAI)',
    );

    // All 7 personas present in Voice Coach dropdown
    const personaSelect = screen.getByLabelText(
      'Voice Coach',
    ) as HTMLSelectElement;
    expect(personaSelect.options).toHaveLength(7);
    fireEvent.change(personaSelect, { target: { value: 'drill_sergeant' } });
    expect(screen.getByText(/Relentless accountability/i)).toBeInTheDocument();
    fireEvent.change(personaSelect, { target: { value: 'zen_counterpuncher' } });
    expect(screen.getByText(/flow-state precision/i)).toBeInTheDocument();

    // Custom Min/Sec picker sets 1:35 (95s) and updates HUD + SummaryModal
    const minSelect = screen.getByLabelText('Round minutes');
    const secSelect = screen.getByLabelText('Round seconds');
    fireEvent.change(minSelect, { target: { value: '1' } });
    fireEvent.change(secSelect, { target: { value: '35' } });
    expect(screen.getByLabelText('Selected round length')).toHaveTextContent(
      '1:35',
    );
    expect(screen.getByLabelText('Round timer')).toHaveTextContent('01:35');
    expect(
      JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')
        .roundDurationSeconds,
    ).toBe(95);

    // Clamps below 0:10 (0 min + 5 sec -> 0:10)
    fireEvent.change(minSelect, { target: { value: '0' } });
    fireEvent.change(secSelect, { target: { value: '5' } });
    expect(screen.getByLabelText('Selected round length')).toHaveTextContent(
      '0:10',
    );
    expect(screen.getByLabelText('Round timer')).toHaveTextContent('00:10');
    expect(secSelect).toHaveValue('10');

    // Clamps above 10:00 (10 min + 30 sec -> 10:00)
    fireEvent.change(secSelect, { target: { value: '30' } });
    fireEvent.change(minSelect, { target: { value: '10' } });
    expect(screen.getByLabelText('Selected round length')).toHaveTextContent(
      '10:00',
    );
    expect(screen.getByLabelText('Round timer')).toHaveTextContent('10:00');
    expect(secSelect).toHaveValue('0');
  });

  it('displays "Feet out of frame" in SummaryModal and FEET OUT OF FRAME in HUD when ankles were not tracked', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('Offline'));
    vi.stubGlobal('fetch', fetchMock);

    // Camera mode without frames -> untracked footwork
    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByLabelText('Footwork status')).toHaveTextContent(
      'FEET OUT OF FRAME',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Round' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'End Round' }));
      await vi.advanceTimersByTimeAsync(1);
    });

    const scorecard = screen.getByLabelText('Round scorecard');
    expect(scorecard).toHaveTextContent('Footwork');
    expect(scorecard).toHaveTextContent('Feet out of frame');
  });

  it('resolves /api/health and /api/summary cleanly when BASE_URL is "/"', async () => {
    vi.stubEnv('BASE_URL', '/');
    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/api/health') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            port: 5852,
            basePath: '',
            llm: { configured: true, provider: 'openai' },
            tts: { configured: false, provider: 'none' },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          headline: 'Root Mounted Summary',
          spokenText: 'Clean round at root base path.',
          strengths: ['Sharp jab'],
          improvements: ['Keep chin tucked'],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.any(Object));
    expect(screen.getByLabelText('Voice quality status')).toHaveTextContent(
      'Round Breakdown: AI Cornerman (OpenAI)',
    );
  });

  it('supports direct /boxingmate/admin routing, PIN unlock/lock persistence, Voice Studio record + consent + save + prewarm, Cloned Voices picker, and confirmed removal resetting active voice', async () => {
    vi.stubEnv('BASE_URL', '/boxingmate/');
    window.history.pushState({}, '', '/boxingmate/admin');

    const storedVoices: Array<{
      id: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
      durationSeconds: number;
      createdAt: string;
      prewarmedCount: number;
    }> = [];

    const expectedPin = '4829';
    const seenAuthHeaders: Array<string | undefined> = [];
    let force401 = false;

    const fetchMock = vi.fn(
      async (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
        const method = init?.method ?? 'GET';
        const pinHeader = init?.headers?.['X-Boxing-Mate-Pin'];
        if (input !== '/boxingmate/api/health') {
          seenAuthHeaders.push(pinHeader);
        }

        if (input === '/boxingmate/api/health') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              port: 5852,
              basePath: '/boxingmate',
              llm: { configured: false, provider: 'none' },
              tts: { configured: false, provider: 'none' },
              pinRequired: true,
              voiceCloning: { configured: true, provider: 'local' },
            }),
          };
        }

        if (input === '/boxingmate/api/auth/verify' && method === 'POST') {
          const parsed = JSON.parse(init?.body ?? '{}') as { pin?: string };
          if (parsed.pin === expectedPin || pinHeader === expectedPin) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, pinRequired: true }),
            };
          }
          return {
            ok: false,
            status: 401,
            headers: new Headers(),
            json: async () => ({ error: 'Invalid PIN.' }),
          };
        }

        if (force401 || pinHeader !== expectedPin) {
          return {
            ok: false,
            status: 401,
            json: async () => ({ error: 'Invalid or missing PIN.' }),
          };
        }

        if (input === '/boxingmate/api/voices' && method === 'GET') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ voices: [...storedVoices] }),
          };
        }

        if (input === '/boxingmate/api/voices' && method === 'POST') {
          const body = JSON.parse(init?.body ?? '{}') as {
            name: string;
            consent: boolean;
            mimeType: string;
            audioBase64: string;
            durationSeconds?: number;
          };
          expect(body.consent).toBe(true);
          expect(body.audioBase64.length).toBeGreaterThan(100);
          const created = {
            id: 'vp_abcdef0123456789',
            name: body.name,
            mimeType: body.mimeType,
            sizeBytes: 2048,
            durationSeconds: body.durationSeconds ?? 12,
            createdAt: '2026-12-20T00:00:00.000Z',
            prewarmedCount: 0,
          };
          storedVoices.push(created);
          return {
            ok: true,
            status: 201,
            json: async () => ({ voice: created }),
          };
        }

        if (
          input === '/boxingmate/api/voices/vp_abcdef0123456789/prewarm' &&
          method === 'POST'
        ) {
          storedVoices[0].prewarmedCount = 17;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              profileId: 'vp_abcdef0123456789',
              synthesized: 17,
              cached: 0,
              total: 17,
            }),
          };
        }

        if (
          input === '/boxingmate/api/voices/vp_abcdef0123456789' &&
          method === 'DELETE'
        ) {
          storedVoices.length = 0;
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, id: 'vp_abcdef0123456789' }),
          };
        }

        return { ok: false, status: 404, json: async () => ({}) };
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const stopTrack = vi.fn();
    const revokedUrls: string[] = [];
    const recorderFactory = (callbacks: {
      onTick: (elapsedSeconds: number) => void;
      onAutoStop: (result: {
        blob: Blob;
        mimeType: string;
        durationSeconds: number;
        previewUrl: string | null;
      } | null) => void;
    }) =>
      new VoiceSampleRecorder({
        getUserMedia: async () =>
          ({ getTracks: () => [{ stop: stopTrack }] }) as unknown as MediaStream,
        isTypeSupported: (mime) => mime === 'audio/webm',
        createRecorder: () => {
          const instance: MediaRecorderLike = {
            state: 'inactive',
            mimeType: 'audio/webm',
            ondataavailable: null,
            onstop: null,
            onerror: null,
            start() {
              (instance as { state: string }).state = 'recording';
              instance.ondataavailable?.({
                data: new Blob([new Uint8Array(1500)], { type: 'audio/webm' }),
              });
            },
            stop() {
              (instance as { state: string }).state = 'inactive';
              instance.onstop?.();
            },
          };
          return instance;
        },
        urlApi: {
          createObjectURL: () => 'blob:studio-preview',
          revokeObjectURL: (u) => {
            revokedUrls.push(u);
          },
        },
        onTick: callbacks.onTick,
        onAutoStop: callbacks.onAutoStop,
      });

    render(<App voiceRecorderFactory={recorderFactory} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    // Direct /boxingmate/admin renders Voice Admin locked by Funnel PIN
    expect(screen.getByRole('heading', { name: 'Voice Admin' })).toBeInTheDocument();
    expect(screen.getByText('Local Voice Cloning: Ready')).toBeInTheDocument();
    expect(screen.getByText('Funnel PIN Required')).toBeInTheDocument();

    // Unlock with wrong PIN -> shows error
    fireEvent.change(screen.getByLabelText('Access PIN'), {
      target: { value: '0000' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid PIN.');

    // Unlock with valid PIN -> persists in localStorage & shows saved list
    fireEvent.change(screen.getByLabelText('Access PIN'), {
      target: { value: expectedPin },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(localStorage.getItem(PIN_STORAGE_KEY)).toBe(expectedPin);
    expect(screen.getByText('Saved Voice Profiles (0)')).toBeInTheDocument();

    // Open Voice Studio modal
    fireEvent.click(screen.getAllByRole('button', { name: '+ Record / Add Voice' })[0]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/High-Energy 20s Boxing Script/i)).toBeInTheDocument();

    // Fill name, record sample, stop -> preview + mic track stopped
    fireEvent.change(screen.getByPlaceholderText('e.g., Coach Marcus'), {
      target: { value: 'Coach Marcus' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record Sample' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop Recording' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Listen back preview')).toHaveAttribute(
      'src',
      'blob:studio-preview',
    );

    // Require consent checkbox before saving
    fireEvent.click(screen.getByRole('button', { name: 'Save & Pre-Warm' }));
    expect(screen.getByRole('alert')).toHaveTextContent('permission');

    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save & Pre-Warm' }));
      await vi.advanceTimersByTimeAsync(10);
    });

    // Modal closed, preview ObjectURL revoked, profile listed & active with 17/17 pre-warmed cues
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(revokedUrls).toContain('blob:studio-preview');
    expect(screen.getByText('Coach Marcus')).toBeInTheDocument();
    expect(screen.getByText(/Pre-warmed 17 \/ 17/)).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}').customVoiceProfileId).toBe(
      'vp_abcdef0123456789',
    );

    // Navigate back to Coach view -> Cloned Voices optgroup appears & is selected
    fireEvent.click(screen.getByRole('button', { name: '← Back to Coach' }));
    expect(window.location.pathname).toBe('/boxingmate/');
    const coachSelect = screen.getByLabelText('Voice Coach') as HTMLSelectElement;
    expect(coachSelect.value).toBe('vp_abcdef0123456789');
    expect(screen.getByRole('group', { name: 'Cloned Voices' })).toBeInTheDocument();
    expect(screen.getByLabelText('Voice quality status')).toHaveTextContent(
      'Cloned Coach Voice (Coach Marcus)',
    );

    // Navigate back to Voice Admin via header button, test inline Remove confirmation resetting active voice
    fireEvent.click(screen.getAllByRole('button', { name: 'Voice Admin' })[0]);
    expect(window.location.pathname).toBe('/boxingmate/admin');

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(
      screen.getByText(
        /Remove Coach Marcus\? This permanently deletes their voice sample and cached audio clips\./,
      ),
    ).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Remove' }));
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(screen.queryByText('Coach Marcus')).not.toBeInTheDocument();
    const afterDeleteSettings = JSON.parse(
      localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}',
    ) as { customVoiceProfileId: string | null; voicePersona: string };
    expect(afterDeleteSettings.customVoiceProfileId).toBeNull();
    expect(afterDeleteSettings.voicePersona).toBe('default_male');

    // 401 clears stored PIN cleanly
    force401 = true;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(localStorage.getItem(PIN_STORAGE_KEY)).toBeNull();
    expect(screen.getByText('Funnel PIN Required')).toBeInTheDocument();
    expect(seenAuthHeaders.includes(expectedPin)).toBe(true);

    // Reset URL for subsequent tests
    window.history.pushState({}, '', '/');
  });

  it('works cleanly inside React StrictMode, cancels pending getUserMedia on file upload, and prevents synchronous double-clicks on Save / Confirm Remove / Pre-Warm', async () => {
    vi.useRealTimers();

    // 1. StrictMode mount -> cleanup -> remount + Record Sample works (no "Recorder has been closed.")
    let resolveMic!: (stream: MediaStream) => void;
    const lateTrackStop = vi.fn();
    let recStartCount = 0;

    const strictRecorderFactory = (callbacks: {
      onTick: (elapsedSeconds: number) => void;
      onAutoStop: (result: {
        blob: Blob;
        mimeType: string;
        durationSeconds: number;
        previewUrl: string | null;
      } | null) => void;
    }) =>
      new VoiceSampleRecorder({
        getUserMedia: () =>
          new Promise<MediaStream>((resolve) => {
            resolveMic = resolve;
          }),
        createRecorder: () => ({
          state: 'inactive',
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            recStartCount += 1;
          },
          stop() {},
        }),
        urlApi: {
          createObjectURL: () => 'blob:upload-preview',
          revokeObjectURL: () => {},
        },
        onTick: callbacks.onTick,
        onAutoStop: callbacks.onAutoStop,
      });

    let postVoiceCalls = 0;
    let resolvePostVoice!: () => void;
    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/boxingmate/api/voices') {
        postVoiceCalls += 1;
        await new Promise<void>((resolve) => {
          resolvePostVoice = resolve;
        });
        return {
          ok: true,
          status: 201,
          json: async () => ({
            voice: {
              id: 'vp_0123456789abcdef',
              name: 'Double Click Test',
              mimeType: 'audio/wav',
              sizeBytes: 1500,
              durationSeconds: null,
              createdAt: '2026-12-20T00:00:00.000Z',
              prewarmedCount: 0,
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);

    const onSaved = vi.fn();
    const { unmount } = render(
      <StrictMode>
        <VoiceStudioModal
          voiceCloningConfigured={false}
          accessPin="4829"
          recorderFactory={strictRecorderFactory}
          onUnauthorized={vi.fn()}
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </StrictMode>,
    );

    // Click Record Sample inside StrictMode -> mic prompt opens (no error alert!)
    fireEvent.click(screen.getByRole('button', { name: 'Record Sample' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // 2. Upload file while getUserMedia is pending -> cancels mic request, stops late tracks, never starts recording
    const fileInput = screen.getByLabelText('Or Upload Audio File') as HTMLInputElement;
    const wavFile = new File([new Uint8Array(1500)], 'sample.wav', {
      type: 'audio/wav',
    });
    fireEvent.change(fileInput, { target: { files: [wavFile] } });

    resolveMic({ getTracks: () => [{ stop: lateTrackStop }] } as unknown as MediaStream);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(lateTrackStop).toHaveBeenCalledTimes(1);
    expect(recStartCount).toBe(0);
    expect(screen.getByText(/Uploaded sample\.wav/)).toBeInTheDocument();

    // 3. Synchronous double-click on Save Voice Profile fires only ONE POST /api/voices
    fireEvent.change(screen.getByPlaceholderText('e.g., Coach Marcus'), {
      target: { value: 'Double Click Test' },
    });
    fireEvent.click(screen.getByRole('checkbox'));

    const saveBtn = screen.getByRole('button', { name: 'Save Voice Profile' });
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
      await Promise.resolve();
    });
    expect(postVoiceCalls).toBe(1);
    resolvePostVoice?.();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    unmount();

    // 4. Synchronous double-clicks on Confirm Remove and Pre-Warm in VoiceAdminPage fire only ONCE
    let delCalls = 0;
    let prewarmCalls = 0;
    let releaseAdminAction!: () => void;
    const onDeleteVoice = vi.fn(async () => {
      delCalls += 1;
      await new Promise<void>((resolve) => {
        releaseAdminAction = resolve;
      });
    });
    const onPrewarmVoice = vi.fn(async () => {
      prewarmCalls += 1;
      await new Promise<void>((resolve) => {
        releaseAdminAction = resolve;
      });
    });

    render(
      <VoiceAdminPage
        voices={[
          {
            id: 'vp_0123456789abcdef',
            name: 'Coach Marcus',
            createdAt: '2026-12-20T00:00:00.000Z',
            sampleMimeType: 'audio/wav',
            sampleSizeBytes: 2048,
            prewarmedCount: 0,
          },
        ]}
        voicesLoading={false}
        voicesError={null}
        activeProfileId={null}
        voiceCloningConfigured={true}
        serverOnline={true}
        pinRequired={false}
        pinUnlocked={true}
        pinBusy={false}
        pinError={null}
        prewarmingId={null}
        deletingId={null}
        statusMessage={null}
        onBack={vi.fn()}
        onUnlockPin={vi.fn(async () => true)}
        onLockPin={vi.fn()}
        onRefreshVoices={vi.fn()}
        onUseVoice={vi.fn()}
        onTestVoice={vi.fn()}
        onPrewarmVoice={onPrewarmVoice}
        onDeleteVoice={onDeleteVoice}
        onOpenStudio={vi.fn()}
      />,
    );

    const prewarmBtn = screen.getByRole('button', { name: 'Pre-Warm' });
    await act(async () => {
      prewarmBtn.click();
      prewarmBtn.click();
      await Promise.resolve();
    });
    expect(prewarmCalls).toBe(1);
    releaseAdminAction?.();
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    const confirmRemoveBtn = screen.getByRole('button', { name: 'Confirm Remove' });
    await act(async () => {
      confirmRemoveBtn.click();
      confirmRemoveBtn.click();
      await Promise.resolve();
    });
    expect(delCalls).toBe(1);
    releaseAdminAction?.();
    await act(async () => {
      await Promise.resolve();
    });
  });
});
