// Определение текущей сети.
// SSID система отдаёт только при выданном доступе к геолокации (iOS: ещё и entitlement
// «Access Wi‑Fi Information» — он прописан в app.json). Наружу уходит только хэш SSID.
import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { normalizeBssid, normalizeSsid, type NetType } from '@ryadom/shared';
import { Platform } from 'react-native';

if (Platform.OS === 'ios') NetInfo.configure({ shouldFetchWiFiSSID: true });

export interface NetworkState {
  type: NetType;
  ssid: string | null;
  /** BSSID точки доступа — на сервер уходит только хэш его первых 5 байт; VPN на него не влияет */
  bssid: string | null;
  connected: boolean;
}

function toState(s: NetInfoState): NetworkState {
  const type: NetType =
    s.type === 'wifi' ? 'wifi' : s.type === 'ethernet' ? 'ethernet' : s.type === 'cellular' ? 'cellular' : 'unknown';
  const details = s.type === 'wifi' ? (s.details as { ssid?: string | null; bssid?: string | null } | null) : null;
  const ssid = normalizeSsid(details?.ssid);
  const bssid = normalizeBssid(details?.bssid);
  return { type, ssid, bssid, connected: s.isConnected !== false };
}

export async function readNetwork(): Promise<NetworkState> {
  return toState(await NetInfo.fetch());
}

export function subscribeNetwork(cb: (s: NetworkState) => void): () => void {
  return NetInfo.addEventListener((s) => cb(toState(s)));
}

export const sameNetwork = (a: NetworkState, b: NetworkState) =>
  a.type === b.type && a.ssid === b.ssid && a.bssid === b.bssid && a.connected === b.connected;
