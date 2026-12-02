// Direct routes (Kriya item 72): one verb, one fixed command, no raw shell for the agent. The same allow-lists as the
// phone bridge (host/pb_drive.go): Settings pages by name, a few safe settings, https links opened inside one app.
export const SETTINGS_PAGES = {
  wifi: 'android.settings.WIFI_SETTINGS', bluetooth: 'android.settings.BLUETOOTH_SETTINGS', display: 'android.settings.DISPLAY_SETTINGS',
  sound: 'android.settings.SOUND_SETTINGS', battery: 'android.intent.action.POWER_USAGE_SUMMARY', location: 'android.settings.LOCATION_SOURCE_SETTINGS',
  apps: 'android.settings.MANAGE_APPLICATIONS_SETTINGS', app: 'android.settings.APPLICATION_DETAILS_SETTINGS', app_notifications: 'android.settings.APP_NOTIFICATION_SETTINGS',
  notifications: 'android.settings.NOTIFICATION_SETTINGS', date: 'android.settings.DATE_SETTINGS', language: 'android.settings.LOCALE_SETTINGS',
  storage: 'android.settings.INTERNAL_STORAGE_SETTINGS', data_usage: 'android.settings.DATA_USAGE_SETTINGS', network: 'android.settings.WIRELESS_SETTINGS',
  airplane: 'android.settings.AIRPLANE_MODE_SETTINGS', nfc: 'android.settings.NFC_SETTINGS', settings: 'android.settings.SETTINGS',
  default_apps: 'android.settings.MANAGE_DEFAULT_APPS_SETTINGS', night_light: 'android.settings.NIGHT_DISPLAY_SETTINGS', dnd: 'android.settings.ZEN_MODE_PRIORITY_SETTINGS',
  cast: 'android.settings.CAST_SETTINGS', mobile_data: 'android.settings.DATA_ROAMING_SETTINGS', hotspot: 'android.settings.TETHER_SETTINGS',
};
const intIn = (lo, hi) => (v) => /^\d+$/.test(v) && Number(v) >= lo && Number(v) <= hi;
export const SAFE_SETTINGS = {
  screen_off_timeout: { ns: 'system', ok: intIn(10000, 1800000), hint: 'milliseconds, 10000–1800000 (a work policy may cap it)' },
  screen_brightness: { ns: 'system', ok: intIn(0, 255), hint: '0–255' },
  screen_brightness_mode: { ns: 'system', ok: intIn(0, 1), hint: '0 manual, 1 adaptive' },
  accelerometer_rotation: { ns: 'system', ok: intIn(0, 1), hint: '0 or 1 (auto-rotate)' },
  haptic_feedback_enabled: { ns: 'system', ok: intIn(0, 1), hint: '0 or 1' },
  font_scale: { ns: 'system', ok: (v) => /^\d+(\.\d+)?$/.test(v) && Number(v) >= 0.85 && Number(v) <= 2, hint: '0.85–2.0' },
};
export const UNSAFE_SETTING = /adb|lock|password|pin|pattern|account|develop|install|verifier|usb|debug|secure|credential|accessib|device_admin|vpn|biometric|face|finger/i;
export const APP_URL = /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[^\s'"\\]*)?$/;

/** A setting the agent may read / write, or an Error saying why not. */
export function safeSetting(key) {
  const s = SAFE_SETTINGS[String(key).trim()];
  if (s) return s;
  const why = UNSAFE_SETTING.test(key) ? 'security-related: never changed by Kriya' : 'not on the list';
  throw new Error(`setting "${String(key).slice(0, 40)}" is ${why} (settings: ${Object.keys(SAFE_SETTINGS).sort().join(', ')}, keep_awake)`);
}
