import * as ImagePicker from 'expo-image-picker';

import { readBytes } from '@/lib/read-bytes';
import { supabase } from '@/lib/supabase';
import type { PhotoKind } from '@/lib/types';

export const PHOTO_BUCKET = 'job-photos';

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/webp': 'webp',
};

/**
 * Lets the user take or choose a photo, uploads it to `<jobId>/…` and records it.
 * Returns null if they cancelled; throws with a user-readable message on failure.
 */
export async function addJobPhoto(jobId: string, kind: PhotoKind, source: 'camera' | 'library', userId: string) {
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new Error('Camera permission is off for CleanOps. Turn it on in Settings.');
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6, exif: false };
  const result =
    source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled || !result.assets?.length) return null;

  const asset = result.assets[0];
  const contentType = asset.mimeType ?? 'image/jpeg';
  const ext = EXT[contentType] ?? 'jpg';
  const path = `${jobId}/${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

  const bytes = await readBytes(asset.uri);
  const { error: uploadError } = await supabase.storage.from(PHOTO_BUCKET).upload(path, bytes, { contentType });
  if (uploadError) throw new Error(`Upload failed: ${uploadError.message}`);

  const { error: rowError } = await supabase
    .from('job_photos')
    .insert({ job_id: jobId, kind, storage_path: path, taken_by: userId });
  if (rowError) {
    // Don't leave an unlisted file behind; report the original problem either way.
    const { error: cleanupError } = await supabase.storage.from(PHOTO_BUCKET).remove([path]);
    if (cleanupError) console.error('[photos] orphaned upload could not be removed', path, cleanupError);
    throw new Error(`Saving the photo failed: ${rowError.message}`);
  }
  return path;
}

export async function removeJobPhoto(photo: { id: string; storage_path: string }) {
  const { error: rowError } = await supabase.from('job_photos').delete().eq('id', photo.id);
  if (rowError) throw new Error(rowError.message);
  const { error: fileError } = await supabase.storage.from(PHOTO_BUCKET).remove([photo.storage_path]);
  if (fileError) console.error('[photos] row deleted but file remains', photo.storage_path, fileError);
}

/** Signed URLs (1 h) for private photos, keyed by storage path. */
export async function signedPhotoUrls(paths: string[]): Promise<Record<string, string>> {
  if (paths.length === 0) return {};
  const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600);
  if (error) throw new Error(error.message);
  const out: Record<string, string> = {};
  for (const item of data ?? []) {
    if (item.signedUrl && item.path) out[item.path] = item.signedUrl;
    else if (item.error) console.error('[photos] signing failed', item.path, item.error);
  }
  return out;
}
