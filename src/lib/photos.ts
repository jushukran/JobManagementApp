import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import { readBytes } from '@/lib/read-bytes';
import { supabase } from '@/lib/supabase';
import type { PhotoKind } from '@/lib/types';

export const PHOTO_BUCKET = 'job-photos';

// A phone photo (12 MP+) shrinks to roughly 200–400 KB; enough to show the work, cheap to store.
const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.7;

/** Resizes so the long edge is at most MAX_EDGE and re-encodes as JPEG. Same API on web (canvas). */
async function compressPhoto(asset: ImagePicker.ImagePickerAsset): Promise<string> {
  const ctx = ImageManipulator.manipulate(asset.uri);
  if (Math.max(asset.width, asset.height) > MAX_EDGE) {
    ctx.resize(asset.width >= asset.height ? { width: MAX_EDGE } : { height: MAX_EDGE });
  }
  const image = await ctx.renderAsync();
  const saved = await image.saveAsync({ compress: JPEG_QUALITY, format: SaveFormat.JPEG });
  return saved.uri;
}

/**
 * Lets the user take or choose a photo, uploads it to `<orgId>/<jobId>/…` (the job's own org; storage
 * policies require it to be the caller's current org) and records it.
 * Returns null if they cancelled; throws with a user-readable message on failure.
 */
export async function addJobPhoto(jobId: string, kind: PhotoKind, source: 'camera' | 'library', userId: string) {
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new Error('Camera permission is off for CleanOps. Turn it on in Settings.');
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1, exif: false };
  const result =
    source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled || !result.assets?.length) return null;

  const contentType = 'image/jpeg';
  const { data: job, error: jobError } = await supabase.from('jobs').select('org_id').eq('id', jobId).single();
  if (jobError) throw new Error(`Couldn't find the job: ${jobError.message}`);
  const path = `${job.org_id}/${jobId}/${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;

  let uri: string;
  try {
    uri = await compressPhoto(result.assets[0]);
  } catch (e) {
    console.error('[photos] compression failed', e);
    throw new Error("Couldn't prepare that photo. Try another one, or take it again.");
  }
  const bytes = await readBytes(uri);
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
