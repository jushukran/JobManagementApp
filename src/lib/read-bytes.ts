import { File } from 'expo-file-system';

/** Reads a local file URI (e.g. from the image picker) into memory for upload. Native version. */
export function readBytes(uri: string): Promise<ArrayBuffer> {
  return new File(uri).arrayBuffer();
}
