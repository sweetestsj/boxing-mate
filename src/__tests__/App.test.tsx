import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { SETTINGS_STORAGE_KEY } from '../core/settings';

describe('App', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders Boxing Mate vertical slice with default settings and hand-wrap controls', () => {
    render(<App />);

    expect(
      screen.getByRole('heading', { name: 'Boxing Mate' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Round timer')).toHaveTextContent('03:00');
    expect(screen.getByLabelText('Voice Coach')).toHaveValue('default_male');
    expect(
      screen.getByRole('button', { name: 'Start Round' }),
    ).toBeInTheDocument();
  });

  it('reflects persisted settings loaded from localStorage', () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        roundDurationSeconds: 60,
        voicePersona: 'old_school_cornerman',
        demoMode: true,
      }),
    );

    render(<App />);

    expect(screen.getByLabelText('Round timer')).toHaveTextContent('01:00');
    expect(screen.getByLabelText('Voice Coach')).toHaveValue(
      'old_school_cornerman',
    );
    expect(screen.getByRole('tab', { name: 'Demo' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});
