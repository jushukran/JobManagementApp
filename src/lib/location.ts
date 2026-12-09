import * as Location from 'expo-location';
import { Platform } from 'react-native';

export type Fix = { lat: number; lng: number; accuracy: number | null };
/** `blocked`: the phone or browser refuses location (no prompt is possible); the user must change a setting. */
export type FixResult = { fix: Fix; error?: undefined; blocked?: undefined } | { fix: null; error: string; blocked?: boolean };

const FIX_TIMEOUT_MS = 20_000;

/** One foreground GPS reading. Never throws: failures come back as a message to show the user. */
export async function getFix(): Promise<FixResult> {
  if (Platform.OS === 'web') return webFix();
  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (!perm.granted) {
      return { fix: null, blocked: true, error: 'Location permission is off for CleanOps.' };
    }
    const pos = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timed out waiting for a GPS fix.')), FIX_TIMEOUT_MS),
      ),
    ]);
    return { fix: { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy } };
  } catch (e) {
    console.error('[location] getFix failed', e);
    return { fix: null, error: e instanceof Error ? e.message : String(e) };
  }
}

// expo-location's web permission request reports a GPS timeout or "position unavailable" as permission
// denied, so on web the browser API is called directly to tell the cleaner the real reason.
function webFix(): Promise<FixResult> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.resolve({ fix: null, error: "This browser can't share your location." });
  }
  return new Promise((resolve) =>
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({ fix: { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy } }),
      (err) => {
        console.error('[location] web getCurrentPosition failed', err.code, err.message);
        resolve(
          err.code === err.PERMISSION_DENIED
            ? { fix: null, blocked: true, error: 'Location is blocked for this site.' }
            : {
                fix: null,
                error:
                  err.code === err.TIMEOUT
                    ? 'Timed out waiting for a GPS fix. Step outside or near a window and try again'
                    : "Your phone couldn't get a location fix. Check that Location is on and try again",
              },
        );
      },
      { enableHighAccuracy: true, timeout: FIX_TIMEOUT_MS, maximumAge: 0 },
    ),
  );
}

export const mapsUrl = (lat: number, lng: number) => `https://maps.google.com/?q=${lat},${lng}`;

export const formatDistance = (m: number | null | undefined) =>
  m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
