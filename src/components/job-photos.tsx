import { Image } from 'expo-image';
import { useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Chips, Empty, ErrorText, Heading } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { addJobPhoto, removeJobPhoto } from '@/lib/photos';
import type { JobPhoto, PhotoKind } from '@/lib/types';

const KINDS = [
  { value: 'before', label: 'Before' },
  { value: 'after', label: 'After' },
  { value: 'issue', label: 'Issue' },
] as const;

type Props = {
  jobId: string;
  photos: JobPhoto[];
  urls: Record<string, string>;
  /** Owner, or a cleaner assigned to the job. */
  canAdd: boolean;
  userId: string;
  isOwner: boolean;
  onChanged: () => Promise<void>;
};

export function JobPhotos({ jobId, photos, urls, canAdd, userId, isOwner, onChanged }: Props) {
  const theme = useTheme();
  const [kind, setKind] = useState<PhotoKind>('before');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function add(source: 'camera' | 'library') {
    setBusy(source);
    setError(null);
    try {
      const path = await addJobPhoto(jobId, kind, source, userId);
      if (path) await onChanged();
    } catch (e) {
      console.error('[photos] add failed', e);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove(photo: JobPhoto) {
    setBusy(photo.id);
    setError(null);
    try {
      await removeJobPhoto(photo);
      await onChanged();
    } catch (e) {
      console.error('[photos] remove failed', e);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Heading>Photos{photos.length ? ` · ${photos.length}` : ''}</Heading>
      {KINDS.map(({ value, label }) => {
        const group = photos.filter((p) => p.kind === value);
        if (group.length === 0) return null;
        return (
          <View key={value} style={styles.group}>
            <ThemedText type="small" themeColor="textSecondary">
              {label}
            </ThemedText>
            <View style={styles.grid}>
              {group.map((p) => {
                const url = urls[p.storage_path];
                const canRemove = isOwner || p.taken_by === userId;
                return (
                  <View key={p.id} style={styles.tile}>
                    <Pressable
                      accessibilityRole="imagebutton"
                      accessibilityLabel={`${label} photo, open full size`}
                      disabled={!url}
                      onPress={() => url && Linking.openURL(url)}>
                      {url ? (
                        <Image source={{ uri: url }} style={styles.thumb} contentFit="cover" />
                      ) : (
                        <View style={[styles.thumb, { backgroundColor: theme.backgroundElement }]} />
                      )}
                    </Pressable>
                    {canRemove ? (
                      <Pressable accessibilityRole="button" disabled={busy !== null} onPress={() => remove(p)}>
                        <ThemedText type="small" style={{ color: theme.danger }}>
                          {busy === p.id ? 'Removing…' : 'Remove'}
                        </ThemedText>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        );
      })}
      {photos.length === 0 ? <Empty>No photos yet.</Empty> : null}

      {canAdd && (
        <>
          <Chips options={KINDS} value={kind} onChange={setKind} />
          <View style={styles.row}>
            <View style={styles.flex}>
              <Button title="Take photo" icon="camera" busy={busy === 'camera'} disabled={busy !== null} onPress={() => add('camera')} />
            </View>
            <View style={styles.flex}>
              <Button
                title="From library"
                icon="image"
                variant="secondary"
                busy={busy === 'library'}
                disabled={busy !== null}
                onPress={() => add('library')}
              />
            </View>
          </View>
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: Spacing.two },
  group: { gap: Spacing.one },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  tile: { gap: 2, alignItems: 'center' },
  thumb: { width: 96, height: 96, borderRadius: 10 },
});
