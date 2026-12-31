import Constants from 'expo-constants';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import { readBytes } from '@/lib/read-bytes';
import { supabase } from '@/lib/supabase';

export const ORG_ASSETS_BUCKET = 'org-assets';
const LOGO_EDGE = 512;

export function logoUrl(path: string | null | undefined) {
  return path ? supabase.storage.from(ORG_ASSETS_BUCKET).getPublicUrl(path).data.publicUrl : null;
}

/** Ends a sentence with the name without doubling a trailing period ("INC."). */
export function endSentence(name: string) {
  return name.endsWith('.') ? name : `${name}.`;
}

/** Full booking link on the web build; the path alone elsewhere. */
export function bookingLink(slug: string) {
  const path = `/b/${slug}`;
  if (Platform.OS !== 'web' || typeof window === 'undefined') return path;
  const base = (Constants.expoConfig?.experiments?.baseUrl as string | undefined) ?? '';
  return `${window.location.origin}${base}${path}`;
}

/**
 * Lets the owner pick a logo, shrinks it to at most 512 px (PNG keeps transparency) and uploads it to
 * `<orgId>/logo-<time>.png`. Returns the object name, or null if they cancelled.
 */
export async function uploadLogo(orgId: string) {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, exif: false });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];

  let uri: string;
  try {
    const ctx = ImageManipulator.manipulate(asset.uri);
    if (Math.max(asset.width, asset.height) > LOGO_EDGE) {
      ctx.resize(asset.width >= asset.height ? { width: LOGO_EDGE } : { height: LOGO_EDGE });
    }
    const image = await ctx.renderAsync();
    uri = (await image.saveAsync({ format: SaveFormat.PNG })).uri;
  } catch (e) {
    console.error('[org] logo processing failed', e);
    throw new Error("Couldn't prepare that image. Try a PNG or JPEG.");
  }
  const path = `${orgId}/logo-${Date.now()}.png`;
  const bytes = await readBytes(uri);
  const { error } = await supabase.storage.from(ORG_ASSETS_BUCKET).upload(path, bytes, { contentType: 'image/png' });
  if (error) throw new Error(`Upload failed: ${error.message}`);
  return path;
}

/**
 * Deletes the logo files a business no longer uses: the replaced or removed one, and any that was uploaded but never saved.
 * Call it after saving. A failure is logged, not shown: the logo is saved, and the next save tries again.
 */
export async function removeUnusedLogos(orgId: string, inUse: string | null) {
  const bucket = supabase.storage.from(ORG_ASSETS_BUCKET);
  const { data, error } = await bucket.list(orgId);
  if (error) {
    console.error('[org] listing logos failed', error);
    return;
  }
  const unused = data.map((f) => `${orgId}/${f.name}`).filter((path) => path !== inUse);
  if (!unused.length) return;
  const { data: removed, error: removeError } = await bucket.remove(unused);
  if (removeError || removed.length !== unused.length) {
    console.error('[org] deleting old logos failed', removeError ?? `${removed?.length ?? 0} of ${unused.length} deleted`);
  }
}
