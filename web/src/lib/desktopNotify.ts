import type { Notification } from '@shared/types';
import { webPushActive } from './webPush';

export type BrowserNotifPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export function browserNotificationPermission(): BrowserNotifPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return window.Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotifPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  if (window.Notification.permission === 'granted') return 'granted';
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

/**
 * Show a browser desktop notification when permitted and either the tab is
 * hidden or the notification is high priority. Clicking focuses the window and
 * invokes onOpen so Kanto jumps straight to the relevant chat.
 */
export function deliverBrowserNotification(n: Notification, onOpen?: (n: Notification) => void) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (window.Notification.permission !== 'granted' || webPushActive()) return;
  if (!document.hidden && n.priority !== 'high') return;
  try {
    const title = n.title?.trim() || 'Kanto Bot';
    const note = new window.Notification(title, {
      body: n.text,
      tag: n.id,
      silent: n.priority === 'low',
    });
    note.onclick = () => {
      window.focus();
      onOpen?.(n);
      note.close();
    };
  } catch {
    // Ignore browser notification errors in restricted contexts
  }
}
