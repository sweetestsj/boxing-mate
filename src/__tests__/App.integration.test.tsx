import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { SETTINGS_STORAGE_KEY } from '../core/settings';
import type { SummaryAdapter, VoiceAdapter } from '../core/types';
import { PoseTracker } from '../runtime/poseTracker';
import { RoundRecorder } from '../runtime/recorder';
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
    vi.stubEnv('BASE_URL', '/boxing-mate/');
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

  it('defaults summaryAdapter to POST /boxing-mate/api/summary and renders LLM cornerman summary when backend responds', async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/boxing-mate/api/health') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            port: 5852,
            basePath: '/boxing-mate',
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
      (call) => call[0] === '/boxing-mate/api/summary',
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

  it('always posts round summaries to /boxing-mate/api/summary even when customVoiceEndpoint is configured in settings', async () => {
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
      if (input === '/boxing-mate/api/health') {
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
      (call) => call[0] !== '/boxing-mate/api/health',
    );
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0][0]).toBe('/boxing-mate/api/summary');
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

  it('routes Auto default persona to /boxing-mate/api/tts, Auto + Custom Voice persona to Custom TTS Endpoint, and hides endpoint input in Browser Only mode', async () => {
    const ttsCalls: string[] = [];
    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/boxing-mate/api/health') {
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

    // Default Auto + Championship Hype hides Custom TTS Endpoint and routes Test Voice to /boxing-mate/api/tts
    expect(screen.getByLabelText('Voice Engine Override')).toHaveValue('auto');
    expect(
      screen.queryByLabelText('Custom TTS Endpoint'),
    ).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Test Voice' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(ttsCalls).toEqual(['/boxing-mate/api/tts']);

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
      '/boxing-mate/api/tts',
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
      '/boxing-mate/api/tts',
      'https://my-tts.example.com/speak',
    ]);
  });

  it('supports custom Min/Sec round timer selection, clamps into 0:10..10:00, lists all 7 personas, and reflects ElevenLabs/OpenAI HD voice status', async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input === '/boxing-mate/api/health') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            port: 5852,
            basePath: '/boxing-mate',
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
});
