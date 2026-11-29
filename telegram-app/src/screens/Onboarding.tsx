import { useState } from 'react';
import { ProfileForm } from '../components/ProfileForm';
import { Button } from '../components/ui';
import { app, confirmAdult, saveProfile } from '../state';
import { useStore } from '../store';
import { haptics, hasNativeBack, useBackButton } from '../telegram';

const POINTS = [
  [
    '📶',
    'Только те, кто рядом',
    'Вас видят только люди в той же Wi‑Fi сети или те, кто отсканировал QR этого заведения. Ушли — пропали из списка.',
  ],
  [
    '🤫',
    'Контакт — только взаимно',
    'Нажмите «Хочу познакомиться». Если симпатия взаимна, бот пришлёт вам обоим контакты в Telegram. Иначе никто не узнает.',
  ],
  [
    '🔒',
    'Анкета — на устройстве',
    'Анкета хранится в Telegram на этом устройстве. Собеседники видят только псевдоним и анкету, а не ваш аккаунт.',
  ],
] as const;

export function Onboarding() {
  const adult = useStore(app, (s) => s.adult);
  const settings = useStore(app, (s) => s.settings);
  const [step, setStep] = useState<'welcome' | 'profile'>('welcome');
  const [checked, setChecked] = useState(adult);
  useBackButton(step === 'profile' ? () => setStep('welcome') : null);

  if (step === 'welcome') {
    return (
      <div className="screen-scroll onboarding">
        <div className="hero">
          <div className="hero-emoji" aria-hidden>
            👋
          </div>
          <h1 className="hero-title">Рядом</h1>
          <p className="hero-sub">Знакомства с людьми, которые прямо сейчас в том же месте, что и вы: в кафе, поезде, спортзале.</p>
        </div>
        <div className="stack">
          {POINTS.map(([emoji, title, text]) => (
            <div key={title} className="card point">
              <span className="point-emoji" aria-hidden>
                {emoji}
              </span>
              <div>
                <div className="point-title">{title}</div>
                <p className="point-text">{text}</p>
              </div>
            </div>
          ))}
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => {
              haptics.select();
              setChecked(e.target.checked);
            }}
          />
          <span>Мне исполнилось 18 лет, я буду общаться уважительно</span>
        </label>
        <Button
          block
          disabled={!checked}
          onClick={async () => {
            await confirmAdult(true);
            setStep('profile');
          }}
        >
          Продолжить
        </Button>
      </div>
    );
  }

  return (
    <div className="screen-scroll onboarding">
      <div className="page-head">
        {!hasNativeBack() ? (
          <button type="button" className="back-btn" onClick={() => setStep('welcome')}>
            ‹ Назад
          </button>
        ) : null}
        <h1>Ваша анкета</h1>
        <p className="muted">Её увидят люди рядом. Изменить можно в любой момент.</p>
      </div>
      <ProfileForm
        initial={null}
        initialShowPhoto={settings.showTgPhoto}
        submitTitle="Готово — посмотреть, кто рядом"
        onSubmit={(p, showPhoto) => saveProfile(p, showPhoto)}
      />
    </div>
  );
}
