import { useState } from 'react';
import { GENDERS, INTERESTS, tgProfileSchema, type Gender, type InterestId, type TgProfile } from '@ryadom/shared';
import { telegramPhoto } from '../state';
import { haptics, tgUser } from '../telegram';
import { Avatar, Button, Chip, Label, Toggle } from './ui';

export const AVATAR_EMOJI = ['🙂', '😎', '🦊', '🐱', '🐻', '🐼', '🦁', '🐸', '🌸', '🌵', '🍀', '⚡', '🎧', '🎨', '📚', '🏄', '🚲', '🎸'];
export const AVATAR_COLORS = ['#6C4CF1', '#FF5C7A', '#FF9F1C', '#17A066', '#1E88E5', '#00ACC1', '#8E24AA', '#5D4037'];

function errorText(key: string, fallback: string): string {
  switch (key) {
    case 'age':
      return 'Возраст от 18 до 99';
    case 'interests':
      return 'Выберите от 1 до 5 целей';
    case 'nickname':
      return 'Имя от 1 до 32 символов';
    case 'tags':
      return 'До 3 тегов по 24 символа';
    case 'status':
      return 'Статус — до 80 символов';
    case 'bio':
      return 'О себе — до 300 символов';
    default:
      return fallback;
  }
}

export function ProfileForm({
  initial,
  initialShowPhoto,
  submitTitle,
  onSubmit,
  onCancel,
}: {
  initial: TgProfile | null;
  initialShowPhoto: boolean;
  submitTitle: string;
  onSubmit: (p: TgProfile, showTgPhoto: boolean) => Promise<void> | void;
  onCancel?: () => void;
}) {
  const user = tgUser();
  const tgPhoto = telegramPhoto();
  const [nickname, setNickname] = useState(initial?.nickname ?? (user?.first_name ?? '').slice(0, 32));
  const [age, setAge] = useState(initial?.age ? String(initial.age) : '');
  const [gender, setGender] = useState<Gender | undefined>(initial?.gender);
  const [bio, setBio] = useState(initial?.bio ?? '');
  const [status, setStatus] = useState(initial?.status ?? '');
  const [avatar, setAvatar] = useState(initial?.avatar ?? { emoji: AVATAR_EMOJI[0]!, color: AVATAR_COLORS[0]! });
  const [showPhoto, setShowPhoto] = useState(initialShowPhoto && !!tgPhoto);
  const [interests, setInterests] = useState<InterestId[]>(initial?.interests ?? ['chat']);
  const [tags, setTags] = useState((initial?.tags ?? []).join(', '));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const toggleInterest = (id: InterestId) =>
    setInterests((list) => (list.includes(id) ? list.filter((x) => x !== id) : list.length >= 5 ? list : [...list, id]));

  const submit = async () => {
    const candidate = {
      nickname: nickname.trim(),
      age: age.trim() ? Number(age) : undefined,
      gender,
      bio: bio.trim() || undefined,
      status: status.trim() || undefined,
      avatar,
      interests,
      tags: tags
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 3),
    };
    const r = tgProfileSchema.safeParse(candidate);
    if (!r.success) {
      const e: Record<string, string> = {};
      for (const i of r.error.issues) {
        const key = String(i.path[0] ?? 'form');
        e[key] ??= errorText(key, i.message);
      }
      setErrors(e);
      haptics.error();
      const first = document.querySelector(`[data-field="${Object.keys(e)[0]}"]`);
      first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      await onSubmit(r.data, showPhoto);
      haptics.success();
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="form-avatar">
        <Avatar avatar={avatar} photo={showPhoto ? tgPhoto : undefined} size={92} />
      </div>

      <div className="card card-flush">
        <Toggle
          checked={showPhoto}
          onChange={setShowPhoto}
          disabled={!tgPhoto}
          label="Показывать фото из Telegram"
          hint={tgPhoto ? 'Иначе — эмодзи-аватар ниже' : 'Telegram не передал фото профиля — используем эмодзи'}
        />
      </div>

      <div className="field">
        <Label>{showPhoto ? 'Аватар на карте' : 'Аватар'}</Label>
        <div className="emoji-grid">
          {AVATAR_EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              aria-label={`Эмодзи ${e}`}
              aria-pressed={avatar.emoji === e}
              className={`emoji-cell${avatar.emoji === e ? ' is-on' : ''}`}
              onClick={() => {
                haptics.select();
                setAvatar((a) => ({ ...a, emoji: e }));
              }}
            >
              {e}
            </button>
          ))}
        </div>
        <div className="color-row">
          {AVATAR_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Цвет ${c}`}
              aria-pressed={avatar.color === c}
              className={`color-dot${avatar.color === c ? ' is-on' : ''}`}
              style={{ background: c }}
              onClick={() => {
                haptics.select();
                setAvatar((a) => ({ ...a, color: c }));
              }}
            />
          ))}
        </div>
      </div>

      <div className="field" data-field="nickname">
        <Label htmlFor="pf-nick">Имя или ник</Label>
        <input
          id="pf-nick"
          className={`input${errors.nickname ? ' has-error' : ''}`}
          value={nickname}
          maxLength={32}
          placeholder="Например, Аня"
          autoComplete="nickname"
          onChange={(e) => setNickname(e.target.value)}
        />
        {errors.nickname ? <div className="field-error">{errors.nickname}</div> : null}
      </div>

      <div className="field" data-field="interests">
        <Label>Зачем вы здесь · до 5</Label>
        <div className="wrap">
          {INTERESTS.map((i) => (
            <Chip key={i.id} label={`${i.emoji} ${i.label}`} selected={interests.includes(i.id)} onClick={() => toggleInterest(i.id)} />
          ))}
        </div>
        {errors.interests ? <div className="field-error">{errors.interests}</div> : null}
      </div>

      <div className="field" data-field="status">
        <Label htmlFor="pf-status">Статус сейчас</Label>
        <input
          id="pf-status"
          className="input"
          value={status}
          maxLength={80}
          placeholder="Сижу у окна, столик 4 · Вагон 7"
          onChange={(e) => setStatus(e.target.value)}
        />
        <div className="field-hint">Помогает найти вас на месте.</div>
      </div>

      <div className="field" data-field="bio">
        <Label htmlFor="pf-bio">О себе</Label>
        <textarea
          id="pf-bio"
          className="input textarea"
          value={bio}
          maxLength={300}
          rows={3}
          placeholder="Пара слов о себе"
          onChange={(e) => setBio(e.target.value)}
        />
        <div className="field-hint field-count">{bio.length}/300</div>
      </div>

      <div className="field-row">
        <div className="field field-age" data-field="age">
          <Label htmlFor="pf-age">Возраст</Label>
          <input
            id="pf-age"
            className={`input${errors.age ? ' has-error' : ''}`}
            value={age}
            inputMode="numeric"
            placeholder="—"
            onChange={(e) => setAge(e.target.value.replace(/\D/g, '').slice(0, 2))}
          />
        </div>
        <div className="field field-grow">
          <Label>Пол</Label>
          <div className="wrap">
            {GENDERS.map((g) => (
              <Chip key={g.id} label={g.label} selected={gender === g.id} onClick={() => setGender(gender === g.id ? undefined : g.id)} />
            ))}
          </div>
        </div>
      </div>
      {errors.age ? <div className="field-error field-error-standalone">{errors.age}</div> : null}

      <div className="field" data-field="tags">
        <Label htmlFor="pf-tags">Теги</Label>
        <input
          id="pf-tags"
          className={`input${errors.tags ? ' has-error' : ''}`}
          value={tags}
          placeholder="шахматы, бег, джаз"
          onChange={(e) => setTags(e.target.value)}
        />
        {errors.tags ? <div className="field-error">{errors.tags}</div> : <div className="field-hint">До трёх, через запятую</div>}
      </div>

      <div className="note">
        🔒 Анкета хранится в Telegram на этом устройстве. Её видят только люди в том же месте, пока вы отмечены. Ваш
        Telegram-контакт раскрывается только при взаимной симпатии.
      </div>

      <Button type="submit" block disabled={saving}>
        {saving ? 'Сохраняем…' : submitTitle}
      </Button>
      {onCancel ? (
        <Button kind="ghost" block onClick={onCancel}>
          Отмена
        </Button>
      ) : null}
    </form>
  );
}
