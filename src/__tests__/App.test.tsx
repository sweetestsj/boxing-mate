import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { SETTINGS_STORAGE_KEY } from '../core/settings';

describe('App', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders Boxing Mate scaffold with default settings', () => {
    render(<App />);

    expect(
      screen.getByRole('heading', { name: 'Boxing Mate' }),
    ).toBeInTheDocument();
    expect(screen.getByText('3 Minutes')).toBeInTheDocument();
    expect(screen.getByText('Default Male')).toBeInTheDocument();
  });

  it('reflects persisted settings loaded from localStorage', () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        roundDurationSeconds: 60,
        voicePersona: 'old_school_cornerman',
      }),
    );

    render(<App />);

    expect(screen.getByText('1 Minute')).toBeInTheDocument();
    expect(screen.getByText('Old-School Cornerman')).toBeInTheDocument();
  });
});
