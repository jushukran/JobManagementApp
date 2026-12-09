import * as Location from 'expo-location';

export type Fix = { lat: number; lng: number; accuracy: number | null };
export type FixResult = { fix: Fix; error?: undefined } | { fix: null; error: string };

const FIX_TIMEOUT_MS = 20_000;

/** One foreground GPS reading. Never throws: failures come back as a message to show the user. */
export async function getFix(): Promise<FixResult> {
  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (!perm.granted) {
      return { fix: null, error: 'Location permission is off for CleanOps. Turn it on in Settings to check in normally.' };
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

export const mapsUrl = (lat: number, lng: number) => `https://maps.google.com/?q=${lat},${lng}`;

export const formatDistance = (m: number | null | undefined) =>
  m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
