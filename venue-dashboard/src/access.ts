// Права администратора в кабинете: какие разделы админки видны и как назвать набор прав.
import { ADMIN_PERMISSIONS, ADMIN_ROLE_PRESETS, type Account, type AdminPermission } from '@ryadom/shared';
import type { AdminTab } from './routes';

export function hasPerm(account: Account | null, perm: AdminPermission): boolean {
  return account?.permissions?.includes(perm) ?? false;
}

/** Разделы админки, доступные аккаунту (пустой список — админки нет, в том числе на Node-сервере) */
export function adminTabsFor(account: Account | null): AdminTab[] {
  const tabs: AdminTab[] = [];
  if (hasPerm(account, 'venues.review') || hasPerm(account, 'venues.suspend')) tabs.push('venues');
  if (account?.role === 'owner') tabs.push('team');
  if (hasPerm(account, 'users.bans')) tabs.push('bans');
  return tabs;
}

/** Права в порядке ADMIN_PERMISSIONS, без повторов */
export function sortPerms(perms: readonly AdminPermission[]): AdminPermission[] {
  return ADMIN_PERMISSIONS.map((p) => p.id).filter((id) => perms.includes(id));
}

export function samePerms(a: readonly AdminPermission[], b: readonly AdminPermission[]): boolean {
  const x = sortPerms(a);
  const y = sortPerms(b);
  return x.length === y.length && x.every((p, i) => p === y[i]);
}

export function permissionLabel(id: AdminPermission): string {
  return ADMIN_PERMISSIONS.find((p) => p.id === id)?.label ?? id;
}

const SHORT: Record<AdminPermission, string> = {
  'venues.review': 'заявки',
  'venues.suspend': 'блокировки',
  'users.bans': 'баны',
};

/** «заявки, баны» — для подписей в списках */
export function permsShort(perms: readonly AdminPermission[]): string {
  return sortPerms(perms)
    .map((p) => SHORT[p])
    .join(', ');
}

/** Пресет с ровно таким набором прав, если есть */
export function presetOf(perms: readonly AdminPermission[]): (typeof ADMIN_ROLE_PRESETS)[number] | null {
  return ADMIN_ROLE_PRESETS.find((r) => samePerms(r.permissions, perms)) ?? null;
}

/** «Модератор», «Старший модератор» или «Свои права» */
export function roleName(perms: readonly AdminPermission[]): string {
  return presetOf(perms)?.label ?? 'Свои права';
}

/** «проверять заявки заведений и снимать баны пользователей» */
export function permsSentence(perms: readonly AdminPermission[]): string {
  const labels = sortPerms(perms).map((p) => permissionLabel(p).toLowerCase());
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} и ${labels[labels.length - 1]}`;
}
