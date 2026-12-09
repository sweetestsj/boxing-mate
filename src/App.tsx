import { loadSettings } from './core/settings';
import type { VoicePersonaId } from './core/types';

const PERSONA_LABELS: Record<VoicePersonaId, string> = {
  default_male: 'Default Male',
  default_female: 'Default Female',
  old_school_cornerman: 'Old-School Cornerman',
  calm_technician: 'Calm Technician',
  custom: 'Custom Voice',
};

export function App() {
  const settings = loadSettings();
  const minutes = settings.roundDurationSeconds / 60;

  return (
    <main className="app-shell">
      <section className="hero-card" aria-labelledby="app-title">
        <span className="brand-badge">On-Device PWA Coach</span>
        <h1 id="app-title" className="hero-title">
          Boxing Mate
        </h1>
        <p className="hero-subtitle">
          Real-time shadowboxing &amp; bag-work voice coach powered by on-device
          pose tracking.
        </p>

        <dl className="spec-grid">
          <div className="spec-item">
            <dt className="spec-label">Default Round</dt>
            <dd className="spec-value">
              {minutes} {minutes === 1 ? 'Minute' : 'Minutes'}
            </dd>
          </div>
          <div className="spec-item">
            <dt className="spec-label">Cornerman Voice</dt>
            <dd className="spec-value">
              {PERSONA_LABELS[settings.voicePersona]}
            </dd>
          </div>
        </dl>
      </section>
    </main>
  );
}

export default App;
