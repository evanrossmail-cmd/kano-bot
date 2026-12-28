import { api } from './api';

/** Alerts for this browser while Kanto is closed. The service worker (public/sw.js) shows them. */
export const webPushSupported = () =>
  typeof window !== 'undefined' && !window.kanoLaunch && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** iPhone and iPad only offer web alerts to a site opened from the Home Screen. */
export const needsHomeScreen = () => {
  if (typeof window === 'undefined' || window.kanoLaunch) return false;
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return apple && !window.matchMedia('(display-mode: standalone)').matches;
};

let active = false;
/** True while the service worker announces notices here, so the page must not announce them too. */
export const webPushActive = () => active;

const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null;

function deviceName() {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac browser' : 'Browser';
}

async function register(sub: PushSubscription) {
  const { endpoint, keys } = sub.toJSON();
  await api.post('/notifications/web-push', { endpoint, p256dh: keys?.p256dh, auth: keys?.auth, label: deviceName() });
  active = true;
}

/** On each start and after a new sign-in: the server ties alerts to the sign-in that asked for them. */
export async function refreshWebPush(): Promise<boolean> {
  if (!webPushSupported() || Notification.permission !== 'granted') return active = false;
  const sub = await current();
  if (!sub) return active = false;
  const { key } = await api.get<{ key: string }>('/notifications/web-push');
  const used = sub.options.applicationServerKey;
  // A server that lost its key (a new Mac, say) can no longer reach the old subscription.
  if (used && String(new Uint8Array(used)) !== String(bytes(key))) {
    await sub.unsubscribe();
    return enableWebPush();
  }
  await register(sub);
  return true;
}

/** Permission must already be granted. */
export async function enableWebPush(): Promise<boolean> {
  const { key } = await api.get<{ key: string }>('/notifications/web-push');
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;
  await register(await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }));
  return true;
}

export async function disableWebPush() {
  if (!webPushSupported()) return;
  const sub = await current();
  active = false;
  if (!sub) return;
  await api.del('/notifications/web-push?endpoint=' + encodeURIComponent(sub.endpoint)).catch(() => {});
  await sub.unsubscribe();
}
