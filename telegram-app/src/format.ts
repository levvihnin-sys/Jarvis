import { useEffect, useState } from 'react';
import { INTERESTS, type Gender } from '@ryadom/shared';

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export function people(n: number): string {
  return `${n} ${plural(n, 'человек', 'человека', 'человек')}`;
}

export function interestLabel(id: string): string {
  const i = INTERESTS.find((x) => x.id === id);
  return i ? `${i.emoji} ${i.label}` : id;
}

export function interestEmoji(id: string): string {
  return INTERESTS.find((x) => x.id === id)?.emoji ?? '';
}

export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function eventTime(startsAt: number, endsAt: number, now = Date.now()): { live: boolean; text: string } {
  if (startsAt <= now && endsAt > now) return { live: true, text: `Сейчас · до ${clock(endsAt)}` };
  const d = new Date(startsAt);
  const today = new Date(now);
  const tomorrow = new Date(now + 86_400_000);
  const day =
    d.toDateString() === today.toDateString()
      ? 'Сегодня'
      : d.toDateString() === tomorrow.toDateString()
        ? 'Завтра'
        : d.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
  return { live: false, text: `${day} · ${clock(startsAt)}–${clock(endsAt)}` };
}

/** «47 мин», «1 ч 05 мин» */
export function duration(ms: number): string {
  const total = Math.max(1, Math.ceil(ms / 60_000));
  if (total < 60) return `${total} мин`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} ч ${String(m).padStart(2, '0')} мин` : `${h} ч`;
}

/** «помахал», «помахала» или «помахал(а)» — по полу из анкеты. */
export function waved(gender: Gender | undefined): string {
  return gender === 'f' ? 'помахала' : gender === 'm' ? 'помахал' : 'помахал(а)';
}

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
