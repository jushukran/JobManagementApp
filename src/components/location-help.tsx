import { Linking, Platform, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Icon } from '@/components/ui';
import { useTheme } from '@/hooks/use-theme';

type Device = 'native' | 'ios-web' | 'android-web' | 'desktop-web';

function detectDevice(): Device {
  if (Platform.OS !== 'web') return 'native';
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  // iPadOS reports itself as a Mac; touch support gives it away.
  const iPadAsMac = /Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/.test(ua) || iPadAsMac) return 'ios-web';
  if (/Android/.test(ua)) return 'android-web';
  return 'desktop-web';
}

function iosBrowser(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (/CriOS/.test(ua)) return 'Chrome';
  if (/FxiOS/.test(ua)) return 'Firefox';
  if (/EdgiOS/.test(ua)) return 'Edge';
  return 'Safari Websites';
}

/**
 * Shown when the phone or browser refuses location. Browsers only show the permission prompt while the
 * site's setting is still "Ask"; after a Deny (or with Location Services off) the page cannot ask again,
 * so the cleaner has to change a setting — these are the exact steps for their device.
 */
export function LocationHelp({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  const theme = useTheme();
  const device = detectDevice();

  const steps: string[] =
    device === 'ios-web'
      ? [
          'Open the Settings app → Privacy & Security → Location Services, and make sure it is on.',
          `On that same screen, tap ${iosBrowser()} and choose "While Using the App".`,
          ...(iosBrowser() === 'Safari Websites'
            ? ['Back in Safari, tap aA in the address bar → Website Settings → Location → Allow.']
            : []),
          'Come back here and tap Try again.',
        ]
      : device === 'android-web'
        ? [
            'Swipe down from the top of the screen and make sure Location is on.',
            'In Chrome, tap the icon left of the web address → Permissions → Location → Allow.',
            'Come back here and tap Try again.',
          ]
        : device === 'desktop-web'
          ? ['Click the icon left of the web address → Location → Allow.', 'Then tap Try again.']
          : ['Open Settings and allow location for this app ("While Using the App").', 'Then tap Try again.'];

  return (
    <View style={[styles.box, { backgroundColor: theme.warningSoft }]}>
      <View style={styles.head}>
        <Icon name="map-pin" size={18} color={theme.warning} />
        <ThemedText type="smallBold" style={{ color: theme.warning }}>
          Location is turned off for this app
        </ThemedText>
      </View>
      <ThemedText type="small">Your phone isn&apos;t letting the app see your location. To turn it on:</ThemedText>
      {steps.map((step, i) => (
        <View key={step} style={styles.step}>
          <View style={[styles.num, { backgroundColor: theme.warning }]}>
            <ThemedText style={styles.numText}>{i + 1}</ThemedText>
          </View>
          <ThemedText type="small" style={styles.flex}>
            {step}
          </ThemedText>
        </View>
      ))}
      {device === 'native' ? (
        <Button
          title="Open Settings"
          icon="settings"
          variant="secondary"
          onPress={() =>
            Linking.openSettings().catch((e) => console.error('[location] openSettings failed', e))
          }
        />
      ) : null}
      <Button title="Try again" icon="map-pin" busy={busy} onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  box: { borderRadius: 14, padding: 14, gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  num: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  numText: { color: '#FFFFFF', fontSize: 12, lineHeight: 16, fontWeight: 800 },
});
