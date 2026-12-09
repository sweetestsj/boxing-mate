import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { SETTINGS_STORAGE_KEY } from '../core/settings';
import type { VoiceAdapter } from '../core/types';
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
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => createStubCanvas2dContext(),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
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

    // Select 1m duration and verify persisted clock
    fireEvent.click(screen.getByRole('button', { name: '1m' }));
    expect(screen.getByLabelText('Round timer')).toHaveTextContent('01:00');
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

    // Advance 9.5 seconds of active Demo Mode choreography -> punches + guard drop cue!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9500);
    });

    const telemetryContainer = screen.getByLabelText('Live telemetry');
    expect(telemetryContainer).not.toHaveTextContent('Punches0');
    expect(spokenTexts.length).toBeGreaterThanOrEqual(1);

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

    // End Round early -> rings end bell, computes real CornermanSummary, opens SummaryModal & auto-speaks
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'End Round' }));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(bellEndSpy).toHaveBeenCalledTimes(1);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('Cornerman Breakdown')).toBeInTheDocument();
    expect(screen.getByLabelText('Round scorecard')).toBeInTheDocument();
    expect(screen.getByText('What Worked')).toBeInTheDocument();
    expect(screen.getByText('Next Round Focus')).toBeInTheDocument();
    // Auto-spoke summary breakdown
    expect(spokenTexts[spokenTexts.length - 1]).toContain('Time, kid!');

    // Next Round resets cleanly back to idle
    fireEvent.click(screen.getByRole('button', { name: 'Next Round' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Round timer')).toHaveTextContent('01:00');
    expect(
      screen.getByRole('button', { name: 'Start Round' }),
    ).toBeInTheDocument();
    expect(voiceStopped).toBeGreaterThanOrEqual(1);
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
});
