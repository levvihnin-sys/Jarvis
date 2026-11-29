// Базовые элементы интерфейса.
import { useEffect, useState, type ReactNode } from 'react';
import type { Avatar as AvatarT } from '@ryadom/shared';
import { haptics, hasNativeBack } from '../telegram';

export function Button({
  children,
  onClick,
  kind = 'primary',
  size,
  disabled,
  block,
  className,
  type = 'button',
  ariaPressed,
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'on-accent';
  size?: 'small';
  disabled?: boolean;
  block?: boolean;
  className?: string;
  type?: 'button' | 'submit';
  ariaPressed?: boolean;
}) {
  return (
    <button
      type={type}
      className={['btn', `btn-${kind}`, size === 'small' ? 'btn-small' : '', block ? 'btn-block' : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      disabled={disabled}
      aria-pressed={ariaPressed}
      onClick={() => {
        haptics.tap();
        onClick?.();
      }}
    >
      {children}
    </button>
  );
}

export function Chip({
  label,
  selected,
  onClick,
  small,
}: {
  label: string;
  selected?: boolean;
  onClick?: () => void;
  small?: boolean;
}) {
  const cls = ['chip', small ? 'chip-small' : '', selected ? 'chip-on' : ''].filter(Boolean).join(' ');
  if (!onClick) return <span className={cls}>{label}</span>;
  return (
    <button
      type="button"
      className={cls}
      aria-pressed={!!selected}
      onClick={() => {
        haptics.select();
        onClick();
      }}
    >
      {label}
    </button>
  );
}

export function Avatar({
  avatar,
  photo,
  size = 48,
  live,
}: {
  avatar: AvatarT;
  photo?: string;
  size?: number;
  live?: boolean;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [photo]);
  const showPhoto = photo && !broken;
  return (
    <span className="avatar" style={{ width: size, height: size }}>
      {showPhoto ? (
        <img src={photo} alt="" width={size} height={size} onError={() => setBroken(true)} referrerPolicy="no-referrer" />
      ) : (
        <span className="avatar-emoji" style={{ background: avatar.color, fontSize: Math.round(size * 0.5) }}>
          {avatar.emoji}
        </span>
      )}
      {live ? <span className="avatar-live" title="Сейчас в приложении" /> : null}
    </span>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={`toggle-row${disabled ? ' is-disabled' : ''}`}>
      <span className="toggle-text">
        <span className="toggle-label">{label}</span>
        {hint ? <span className="toggle-hint">{hint}</span> : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => {
          haptics.select();
          onChange(e.target.checked);
        }}
      />
    </label>
  );
}

export function Label({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label className="label" htmlFor={htmlFor}>
      {children}
    </label>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="section-title">
      <h2>{children}</h2>
      {right}
    </div>
  );
}

export function Empty({ emoji, title, text, children }: { emoji: string; title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-emoji" aria-hidden>
        {emoji}
      </div>
      <div className="empty-title">{title}</div>
      {text ? <p className="empty-text">{text}</p> : null}
      {children}
    </div>
  );
}

export function Banner({ tone = 'info', children }: { tone?: 'info' | 'warning' | 'danger'; children: ReactNode }) {
  return <div className={`banner banner-${tone}`}>{children}</div>;
}

/** Нижняя шторка поверх экрана. Закрывается свайпом-тапом по фону, ✕ или системной «Назад». */
export function Sheet({ children, onClose, title, label }: { children: ReactNode; onClose: () => void; title?: ReactNode; label: string }) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={label}>
      <div className="backdrop" onClick={onClose} />
      <div className="sheet">
        <div className="sheet-head">
          <span className="sheet-grip" aria-hidden />
          {title ? <div className="sheet-title">{title}</div> : <span />}
          <button type="button" className="icon-btn" aria-label="Закрыть" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** Полноэкранный подэкран (например, редактирование анкеты). */
export function Page({ children, onBack, title }: { children: ReactNode; onBack: () => void; title: string }) {
  return (
    <div className="page" role="dialog" aria-modal="true" aria-label={title}>
      <div className="page-scroll">
        <div className="page-head">
          {!hasNativeBack() ? (
            <button type="button" className="back-btn" onClick={onBack}>
              ‹ Назад
            </button>
          ) : null}
          <h1>{title}</h1>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Модальный вопрос по центру (без системной «Назад»). */
export function Dialog({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="overlay overlay-center" role="alertdialog" aria-modal="true" aria-label={label}>
      <div className="backdrop" />
      <div className="dialog">{children}</div>
    </div>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          className={o.id === value ? 'is-on' : ''}
          onClick={() => {
            haptics.select();
            onChange(o.id);
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
