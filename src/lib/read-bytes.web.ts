/** Web version: picker URIs are blob:/data: URLs, which fetch can read. expo-file-system has no web support. */
export async function readBytes(uri: string): Promise<ArrayBuffer> {
  const res = await fetch(uri);
  if (!res.ok) throw new Error(`Couldn't read the selected file (${res.status}).`);
  return res.arrayBuffer();
}
