import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { BrandMark, Button, ErrorText, Loading } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { brandPalette } from '@/lib/brand';
import { endSentence, logoUrl } from '@/lib/org';
import { supabase } from '@/lib/supabase';
import type { OrgPublic } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

/** Public landing page of one business (/b/<slug>): its brand, and the way in to book. */
export default function BookingLanding() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { session, org: activeOrg, memberships, refreshProfile } = useAuth();
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const insets = useSafeAreaInsets();
  const base = useTheme();

  const { data: org, error, loading } = useLoad(async () => {
    const rows = must(await supabase.rpc('org_public', { p_slug: slug ?? '' })) as OrgPublic[];
    return rows[0] ?? null;
  }, [slug]);

  if (loading) return <Loading />;
  if (error) return <ErrorText>{error}</ErrorText>;

  if (!org) {
    return (
      <View style={[styles.center, { backgroundColor: base.background }]}>
        <ThemedText type="subtitle">Booking link not found</ThemedText>
        <ThemedText themeColor="textSecondary">Check the link with the business that sent it.</ThemedText>
      </View>
    );
  }

  const palette = brandPalette(false, org);
  const logo = logoUrl(org.logo_path);
  const signedInHere = !!session && activeOrg?.id === org.id;
  const isMember = memberships.some((m) => m.org_id === org.id);

  /** join_org: as a prospect (or their client, when the email matches), then that business's home. */
  async function join() {
    setJoining(true);
    setJoinError(null);
    const { error } = await supabase.rpc('join_org', { p_slug: org!.slug });
    if (error) {
      console.error('[booking] join_org failed', error);
      setJoinError(error.message);
      setJoining(false);
      return;
    }
    await refreshProfile();
    setJoining(false);
    router.replace('/');
  }

  return (
    <ScrollView style={{ backgroundColor: base.background }} contentContainerStyle={styles.page}>
      <View style={[styles.hero, { backgroundColor: palette.header, paddingTop: insets.top + Spacing.five }]}>
        {logo ? (
          <Image source={{ uri: logo }} style={styles.logo} contentFit="contain" accessibilityLabel={`${org.name} logo`} />
        ) : (
          <BrandMark size={64} />
        )}
        <Text style={[styles.name, { color: palette.onHeader }]}>{org.name}</Text>
        <Text style={[styles.tag, { color: palette.onHeader }]}>Book a cleaning</Text>
      </View>
      <View style={styles.body}>
        {signedInHere ? (
          <>
            <ThemedText>You&apos;re signed in with {endSentence(org.name)}</ThemedText>
            <Button title="Go to my account" onPress={() => router.replace('/')} />
          </>
        ) : session ? (
          <>
            <ThemedText>
              {isMember
                ? `You're signed in with another business. Switch to ${endSentence(org.name)}`
                : `You're signed in with another business. Use the same account to book with ${endSentence(org.name)}`}
            </ThemedText>
            <ErrorText>{joinError}</ErrorText>
            <Button title={isMember ? `Switch to ${org.name}` : `Book with ${org.name}`} busy={joining} onPress={join} />
            <Button title="Back to my account" variant="secondary" disabled={joining} onPress={() => router.replace('/')} />
          </>
        ) : (
          <>
            <ThemedText>
              Create an account to request a cleaning. {org.name} will confirm the time and send you a quote.
            </ThemedText>
            <Button
              title="Create an account"
              onPress={() => router.push({ pathname: '/sign-in', params: { org: org.slug, mode: 'sign-up' } })}
            />
            <Button
              title="I already have an account"
              variant="secondary"
              onPress={() => router.push({ pathname: '/sign-in', params: { org: org.slug } })}
            />
          </>
        )}
        <ThemedText type="small" themeColor="textSecondary" style={styles.footer}>
          Bookings run on CleanOps.
        </ThemedText>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.four, gap: Spacing.two },
  hero: { alignItems: 'center', gap: Spacing.two, paddingBottom: Spacing.five, paddingHorizontal: Spacing.four },
  logo: { width: 180, height: 90, borderRadius: Radius.sm },
  name: { fontSize: 26, fontWeight: 800, textAlign: 'center' },
  tag: { fontSize: 13, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase', opacity: 0.85 },
  body: { padding: Spacing.four, gap: Spacing.three, width: '100%', maxWidth: 520, alignSelf: 'center' },
  footer: { textAlign: 'center', marginTop: Spacing.four },
});
