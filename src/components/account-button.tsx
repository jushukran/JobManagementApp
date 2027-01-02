import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { InviteCards, useMyInvites } from '@/components/invites';
import { ThemedText } from '@/components/themed-text';
import { Badge, Button, ErrorText, Icon, type Tone } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import type { UserRole } from '@/lib/types';

/** What deleting means for each role; mirrors delete_my_account in the account-deletion migration. */
const DELETE_EFFECT: Record<Exclude<UserRole, 'owner'>, string> = {
  cleaner:
    "Your login, email and phone number are deleted and you're taken off upcoming jobs. If you've worked any jobs, your name, hours, pay statements and signed agreement are kept, because the business must keep payroll records.",
  client: 'Your login is deleted. Your cleaning history, quotes and invoices stay with the business as its records.',
  pending: 'Your login and any requests you sent are deleted.',
};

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
  const { profile, session, signOut, org, memberships, switchOrg } = useAuth();
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const otherOrgs = memberships.filter((m) => m.org_id !== org?.id);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { invites, reload: reloadInvites } = useMyInvites();

  const email = profile?.email ?? session?.user.email ?? '';
  const name = profile?.full_name?.trim() || email;
  const roleKey = profile?.role ?? 'pending';
  const role = ROLE[roleKey];

  function close() {
    setOpen(false);
    setConfirming(false);
    setDeleteError(null);
    setSwitchError(null);
  }

  async function switchTo(orgId: string) {
    setSwitching(orgId);
    setSwitchError(null);
    try {
      await switchOrg(orgId);
      close();
      // Every screen's data belongs to the previous org; start over from the new role's home.
      router.replace('/');
    } catch (e) {
      setSwitchError(e instanceof Error ? e.message : String(e));
    } finally {
      setSwitching(null);
    }
  }

  async function deleteAccount() {
    setDeleting(true);
    setDeleteError(null);
    const { error } = await supabase.rpc('delete_my_account');
    if (error) {
      console.error('[account] delete_my_account failed', error);
      setDeleteError(error.message);
      setDeleting(false);
      return;
    }
    // The server already revoked every session, so only clear this device's copy.
    const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' });
    if (signOutError) console.error('[account] local sign-out after deletion failed', signOutError);
    setDeleting(false);
    close();
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Signed in as ${name}, ${role.label}. Account menu`}
        onPress={() => {
          setOpen(true);
          reloadInvites();
        }}
        style={({ pressed }) => [styles.pill, { opacity: pressed ? 0.8 : 1 }]}>
        <View style={[styles.avatar, { backgroundColor: theme.accent }]}>
          <Text style={[styles.avatarText, { color: theme.onAccent }]}>{initials(name)}</Text>
        </View>
        <Text style={[styles.pillText, { color: theme.onHeader }]}>{role.label}</Text>
        {invites.length > 0 ? (
          <View
            accessibilityLabel={`${invites.length} invite${invites.length === 1 ? '' : 's'} waiting`}
            style={[styles.dot, { backgroundColor: theme.danger }]}
          />
        ) : null}
        <Icon name="chevron-down" size={16} color={theme.onHeader} />
      </Pressable>

      <Modal transparent visible={open} animationType="fade" onRequestClose={close}>
        <View style={[styles.overlay, { backgroundColor: `rgba(${theme.shade}, 0.35)` }]}>
          {/* Behind the menu, never around it: a pressable hides everything inside it from screen readers. */}
          <Pressable accessibilityRole="button" accessibilityLabel="Close account menu" style={StyleSheet.absoluteFill} onPress={close} />
          <View
            style={[
              styles.sheet,
              {
                top: insets.top + 56,
                backgroundColor: theme.surface,
                borderColor: theme.border,
                boxShadow: `0 12px 32px rgba(${theme.shade}, 0.25)`,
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
            {org ? (
              <ThemedText type="small" numberOfLines={1}>
                at {org.name}
              </ThemedText>
            ) : null}
            {otherOrgs.length > 0 && !confirming ? (
              <>
                <ThemedText type="small" themeColor="textSecondary">
                  Switch business
                </ThemedText>
                {otherOrgs.map((m) => (
                  <Button
                    key={m.org_id}
                    title={`${m.organization.name} · ${ROLE[m.role].label}`}
                    icon="repeat"
                    variant="secondary"
                    busy={switching === m.org_id}
                    disabled={switching !== null}
                    onPress={() => switchTo(m.org_id)}
                  />
                ))}
                <ErrorText>{switchError}</ErrorText>
              </>
            ) : null}
            {invites.length > 0 && !confirming ? <InviteCards invites={invites} onAccepted={close} /> : null}
            {confirming && roleKey !== 'owner' ? (
              <>
                <ThemedText type="smallBold" style={styles.name}>
                  Delete your account?
                </ThemedText>
                <ThemedText type="small">{DELETE_EFFECT[roleKey]}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  This can&apos;t be undone.
                </ThemedText>
                <ErrorText>{deleteError}</ErrorText>
                <Button title="Delete my account" icon="trash-2" variant="danger" busy={deleting} onPress={deleteAccount} />
                <Button title="Keep my account" variant="secondary" disabled={deleting} onPress={() => setConfirming(false)} />
              </>
            ) : (
              <>
                <Button
                  title="Sign-in and security"
                  icon="shield-check"
                  variant="secondary"
                  onPress={() => {
                    close();
                    router.push('/security');
                  }}
                />
                <Button
                  title="Start a new business"
                  icon="plus"
                  variant="secondary"
                  onPress={() => {
                    close();
                    router.push('/new-business');
                  }}
                />
                <Button
                  title="Help"
                  icon="circle-question-mark"
                  variant="secondary"
                  onPress={() => {
                    close();
                    router.push('/help');
                  }}
                />
                <Button
                  title="Sign out"
                  icon="log-out"
                  variant="secondary"
                  busy={busy}
                  onPress={async () => {
                    setBusy(true);
                    await signOut();
                    setBusy(false);
                    close();
                  }}
                />
                {roleKey === 'owner' ? (
                  <ThemedText type="small" themeColor="textSecondary">
                    The business owner account can&apos;t be deleted from the app.
                  </ThemedText>
                ) : (
                  <Pressable accessibilityRole="button" onPress={() => setConfirming(true)} style={styles.deleteLink}>
                    <ThemedText type="small" style={{ color: theme.danger }}>
                      Delete my account
                    </ThemedText>
                  </Pressable>
                )}
              </>
            )}
          </View>
        </View>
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
  dot: { width: 8, height: 8, borderRadius: 4 },
  overlay: { flex: 1 },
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
  deleteLink: { alignSelf: 'center', paddingVertical: 4 },
});
