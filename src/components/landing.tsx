import { router } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { BrandMark, Button, Card, Icon, type IconName } from '@/components/ui';
import { Brand, MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const FEATURES: { icon: IconName; title: string; body: string }[] = [
  {
    icon: 'calendar-days',
    title: 'Schedule and recurring visits',
    body: 'Plan one-off and weekly cleanings, assign cleaners, and fill the next weeks in one tap.',
  },
  {
    icon: 'map-pin',
    title: 'GPS check-in and photos',
    body: 'Cleaners check in at the property, tick the checklist and add before and after photos.',
  },
  {
    icon: 'receipt',
    title: 'Quotes, invoices and card payments',
    body: 'HST handled, numbered documents, and clients pay by card straight to your Stripe account.',
  },
  {
    icon: 'users',
    title: 'Your own booking page',
    body: 'Customers book through your link, in your colours, and see their visits in the app.',
  },
];

/** What a signed-out visitor sees at `/`: what JobOps is, and the two ways in. */
export function Landing() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView style={{ backgroundColor: theme.background }} contentContainerStyle={styles.scroll}>
      <View style={[styles.hero, { backgroundColor: Brand.ink, paddingTop: insets.top + Spacing.five }]}>
        <View style={styles.inner}>
          <View style={styles.brandRow}>
            <BrandMark size={56} />
            <View>
              <Text style={styles.brandName}>{Brand.name}</Text>
              <Text style={styles.brandTag}>{Brand.tagline.toUpperCase()}</Text>
            </View>
          </View>
          <Text style={styles.title}>Run your cleaning business from your phone.</Text>
          <Text style={styles.body}>
            Scheduling, check-ins, photos, invoices and payments for you, your cleaners and your clients. 14-day free
            trial, no card needed.
          </Text>
          <View style={styles.actions}>
            <Button
              title="Start free trial"
              icon="sparkles"
              onPress={() => router.push({ pathname: '/sign-in', params: { mode: 'sign-up', intent: 'business' } })}
            />
            <Button title="Sign in" variant="secondary" onPress={() => router.push('/sign-in')} />
          </View>
        </View>
      </View>

      <View style={[styles.inner, styles.section]}>
        {FEATURES.map((f) => (
          <Card key={f.title}>
            <View style={styles.row}>
              <View style={[styles.iconWrap, { backgroundColor: theme.tintSoft }]}>
                <Icon name={f.icon} size={20} color={theme.tint} />
              </View>
              <View style={styles.flex}>
                <ThemedText type="smallBold">{f.title}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {f.body}
                </ThemedText>
              </View>
            </View>
          </Card>
        ))}
        <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
          Booking a cleaning? Use the link your cleaning company sent you, or sign in if you already have an account.
        </ThemedText>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { paddingBottom: Spacing.five },
  hero: { paddingHorizontal: Spacing.four, paddingBottom: Spacing.five },
  inner: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', gap: Spacing.three },
  section: { padding: Spacing.three },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  brandName: { color: '#FFFFFF', fontSize: 22, fontWeight: 800, letterSpacing: -0.3 },
  brandTag: { color: Brand.mint, fontSize: 12, fontWeight: 800, letterSpacing: 3 },
  title: { color: '#FFFFFF', fontSize: 30, lineHeight: 36, fontWeight: 800, marginTop: Spacing.three },
  body: { color: '#C7DCD8', fontSize: 16, lineHeight: 24 },
  actions: { gap: Spacing.two, marginTop: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconWrap: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  center: { textAlign: 'center' },
});
