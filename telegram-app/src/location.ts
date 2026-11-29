// Геопозиция: Telegram LocationManager (Bot API 8.0+), иначе navigator.geolocation.
// Точные координаты не покидают устройство — перед отправкой их огрубляют (coarsenLocation).
import { atLeast, type LocationManager } from './telegram';

export type LocationResult =
  | { ok: true; lat: number; lon: number }
  | { ok: false; reason: 'denied' | 'unavailable'; canOpenSettings: boolean };

function manager(): LocationManager | null {
  const lm = window.Telegram?.WebApp?.LocationManager;
  return lm && atLeast('8.0') ? lm : null;
}

function initManager(lm: LocationManager): Promise<void> {
  if (lm.isInited) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, 4000);
    try {
      lm.init(() => {
        clearTimeout(t);
        resolve();
      });
    } catch {
      clearTimeout(t);
      resolve();
    }
  });
}

function fromBrowser(): Promise<LocationResult> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) {
      resolve({ ok: false, reason: 'unavailable', canOpenSettings: false });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ ok: true, lat: pos.coords.latitude, lon: pos.coords.longitude }),
      (err) =>
        resolve({
          ok: false,
          reason: err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable',
          canOpenSettings: false,
        }),
      { enableHighAccuracy: false, timeout: 12_000, maximumAge: 5 * 60_000 },
    );
  });
}

export async function getDeviceLocation(): Promise<LocationResult> {
  const lm = manager();
  if (lm) {
    await initManager(lm);
    if (lm.isInited && lm.isLocationAvailable) {
      const data = await new Promise<{ latitude: number; longitude: number } | null>((resolve) => {
        try {
          lm.getLocation((d) => resolve(d));
        } catch {
          resolve(null);
        }
      });
      if (data) return { ok: true, lat: data.latitude, lon: data.longitude };
      if (lm.isAccessRequested && !lm.isAccessGranted) {
        return { ok: false, reason: 'denied', canOpenSettings: true };
      }
      return { ok: false, reason: 'unavailable', canOpenSettings: false };
    }
  }
  return fromBrowser();
}

export function openLocationSettings(): void {
  try {
    manager()?.openSettings();
  } catch {
    /* нет в этом клиенте */
  }
}
