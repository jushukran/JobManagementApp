import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Icon, type Tone } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import type { UserRole } from '@/lib/types';

const ROLE: Record<UserRole, { label: string; tone: Tone }> = {
  owner: { label: 'Owner', tone: 'info' },
  cleaner: { label: 'Cleaner', tone: 'success' },
  client: { label: 'Client', tone: 'neutral' },
  pending: { label: 'Waiting for access', tone: 'warning' },
};

function initials(name: string) {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}

/** Header pill that always shows who is signed in and as what, with sign-out behind it. */
export function AccountButton() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { profile, session, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const email = profile?.email ?? session?.user.email ?? '';
  const name = profile?.full_name?.trim() || email;
  const role = ROLE[profile?.role ?? 'pending'];

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Signed in as ${name}, ${role.label}. Account menu`}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.pill, { opacity: pressed ? 0.8 : 1 }]}>
        <View style={[styles.avatar, { backgroundColor: theme.accent }]}>
          <Text style={[styles.avatarText, { color: theme.onAccent }]}>{initials(name)}</Text>
        </View>
        <Text style={[styles.pillText, { color: theme.onHeader }]}>{role.label}</Text>
        <Icon name="chevron-down" size={16} color={theme.onHeader} />
      </Pressable>

      <Modal transparent visible={open} animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable accessibilityLabel="Close account menu" style={styles.overlay} onPress={() => setOpen(false)}>
          <Pressable
            onPress={() => {}}
            style={[
              styles.sheet,
              {
                top: insets.top + 56,
                backgroundColor: theme.surface,
                borderColor: theme.border,
                boxShadow: `0 12px 32px rgba(4, 33, 68, 0.25)`,
              },
            ]}>
            <View style={styles.who}>
              <View style={[styles.avatarLarge, { backgroundColor: theme.accent }]}>
                <Text style={[styles.avatarLargeText, { color: theme.onAccent }]}>{initials(name)}</Text>
              </View>
              <View style={styles.flex}>
                <ThemedText type="smallBold" numberOfLines={1} style={styles.name}>
                  {name}
                </ThemedText>
                {name !== email ? (
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                    {email}
                  </ThemedText>
                ) : null}
              </View>
            </View>
            <ThemedText type="small" themeColor="textSecondary">
              Signed in as
            </ThemedText>
            <Badge label={role.label} tone={role.tone} />
            <Button
              title="Sign out"
              icon="log-out"
              variant="secondary"
              busy={busy}
              onPress={async () => {
                setBusy(true);
                await signOut();
                setBusy(false);
                setOpen(false);
              }}
            />
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

export const accountHeaderRight = () => <AccountButton />;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 4,
    paddingRight: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    marginRight: Spacing.two,
  },
  avatar: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 11, fontWeight: 800 },
  pillText: { fontSize: 13, fontWeight: 700 },
  overlay: { flex: 1, backgroundColor: 'rgba(4, 33, 68, 0.35)' },
  sheet: {
    position: 'absolute',
    right: 12,
    width: 300,
    maxWidth: '92%',
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: 10,
  },
  who: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatarLarge: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  avatarLargeText: { fontSize: 16, fontWeight: 800 },
  name: { fontSize: 16, lineHeight: 22 },
});
