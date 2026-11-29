// Мелкие общие элементы интерфейса.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { VENUE_STATUSES, type VenueStatus } from '@ryadom/shared';

export function venueStatusInfo(status: VenueStatus): (typeof VENUE_STATUSES)[number] {
  return VENUE_STATUSES.find((s) => s.id === status) ?? VENUE_STATUSES[0];
}

/** Статус модерации: На проверке / Подтверждено / Отклонено / Заблокировано */
export function StatusPill({ status, className }: { status: VenueStatus; className?: string }) {
  return (
    <span className={`pill pill-status pill-status-${status}${className ? ` ${className}` : ''}`}>
      {venueStatusInfo(status).label}
    </span>
  );
}

export function Field(props: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | undefined;
  optional?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`field${props.error ? ' has-error' : ''}`}>
      <label className="field-label" htmlFor={props.htmlFor}>
        {props.label}
        {props.optional && <span className="field-optional">необязательно</span>}
      </label>
      {props.children}
      {props.error ? (
        <p className="field-error" role="alert">
          {props.error}
        </p>
      ) : (
        props.hint && <p className="field-hint">{props.hint}</p>
      )}
    </div>
  );
}

export function Banner(props: { kind: 'error' | 'success' | 'info' | 'warn'; children: ReactNode; onRetry?: () => void }) {
  return (
    <div className={`banner banner-${props.kind}`} role={props.kind === 'error' ? 'alert' : 'status'}>
      <div className="banner-body">{props.children}</div>
      {props.onRetry && (
        <button type="button" className="btn btn-small btn-secondary" onClick={props.onRetry}>
          Повторить
        </button>
      )}
    </div>
  );
}

export function Loading({ label = 'Загрузка…' }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}
    </div>
  );
}

export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="logo">
      <rect width="32" height="32" rx="9" fill="var(--accent)" />
      <circle cx="12.5" cy="16" r="5" fill="#fff" />
      <circle cx="19.5" cy="16" r="5" fill="#fff" fillOpacity="0.6" />
    </svg>
  );
}

/** Прокрутить к первому полю с ошибкой и поставить в него фокус (после отрисовки ошибок). */
export function focusFirstError(form: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const el = form?.querySelector<HTMLElement>('.has-error');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (el.matches('.field')) el.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true });
  });
}

/** Роль в админке: «👑 Владелец» / «🛡 Администратор» */
export function RoleBadge({ role }: { role: 'owner' | 'admin' }) {
  return (
    <span className={`pill role-badge role-badge-${role}`}>
      <span aria-hidden="true">{role === 'owner' ? '👑' : '🛡'}</span>
      {role === 'owner' ? 'Владелец' : 'Администратор'}
    </span>
  );
}

/** Кружок с первой буквой имени */
export function Avatar({ name, owner = false }: { name: string; owner?: boolean }) {
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? '?'; // Array.from — не режем эмодзи пополам
  return (
    <span className={`avatar${owner ? ' avatar-owner' : ''}`} aria-hidden="true">
      {letter}
    </span>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // нет Clipboard API (WebView, http) — старый способ через выделение
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Копирование в буфер с отметкой «скопировано» на 2 секунды.
 * copied — ключ последнего скопированного (например, код приглашения), failed — буфер недоступен.
 */
export function useCopy(): { copied: string | null; failed: string | null; copy: (text: string, key?: string) => void } {
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (text: string, key = text) => {
    void copyText(text).then((ok) => {
      clearTimeout(timer.current);
      setCopied(ok ? key : null);
      setFailed(ok ? null : key);
      if (ok) timer.current = setTimeout(() => setCopied(null), 2000);
    });
  };
  return { copied, failed, copy };
}
