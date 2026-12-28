const ID_KEY = 'kano.client.deviceId';
const NAME_KEY = 'kano.client.deviceName';

export interface ClientDevice {
  id: string;
  name: string;
  platform: string;
}

function detectPlatform(ua: string): { platform: string; fallbackName: string } {
  const s = ua.toLowerCase();
  if (s.includes('iphone')) return { platform: 'ios-web', fallbackName: 'iPhone (Web)' };
  if (s.includes('ipad')) return { platform: 'ios-web', fallbackName: 'iPad (Web)' };
  if (s.includes('android')) return { platform: 'android-web', fallbackName: 'Android (Web)' };
  if (s.includes('macintosh') || s.includes('mac os')) return { platform: 'mac-web', fallbackName: 'Mac (Browser)' };
  if (s.includes('windows')) return { platform: 'windows-web', fallbackName: 'Windows (Browser)' };
  if (s.includes('linux')) return { platform: 'linux-web', fallbackName: 'Linux (Browser)' };
  return { platform: 'web', fallbackName: 'Browser' };
}

function makeId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `web-${crypto.randomUUID().slice(0, 12)}`;
    }
  } catch { /* ignore */ }
  return `web-${Math.random().toString(36).slice(2, 12)}`;
}

/** Used when the browser keeps nothing between visits, so one visit is still one device. */
let visitId = '';

export function getClientDevice(): ClientDevice {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const { platform, fallbackName } = detectPlatform(ua);
  let id = '';
  let name = '';
  try {
    id = localStorage.getItem(ID_KEY) || '';
    if (!id) {
      id = makeId();
      localStorage.setItem(ID_KEY, id);
    }
    name = (localStorage.getItem(NAME_KEY) || '').trim();
  } catch {
    id = id || (visitId ||= makeId());
  }
  return {
    id,
    name: name || fallbackName,
    platform,
  };
}

export function setClientDeviceName(name: string): ClientDevice {
  const clean = name.trim().slice(0, 80);
  try {
    if (clean) localStorage.setItem(NAME_KEY, clean);
    else localStorage.removeItem(NAME_KEY);
  } catch { /* ignore */ }
  return getClientDevice();
}
