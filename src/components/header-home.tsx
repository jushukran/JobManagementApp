import { router } from 'expo-router';
import { Platform, Pressable, StyleSheet, Text, type ColorValue } from 'react-native';

import { Icon } from '@/components/ui';

type Props = { canGoBack?: boolean; tintColor?: ColorValue };

/**
 * Detail screens opened directly (reload, shared link, Stripe return) have nothing to go back to, so the
 * stack shows no back button. This shows Home there instead; `/` redirects to the role's home.
 * On web a custom headerLeft hides the built-in back button, so it also draws Back itself.
 */
function HeaderBackOrHome({ canGoBack, tintColor }: Props) {
  const color = typeof tintColor === 'string' ? tintColor : '#FFFFFF';
  const label = canGoBack ? 'Back' : 'Home';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => (canGoBack ? router.back() : router.replace('/'))}
      style={styles.button}>
      <Icon name={canGoBack ? 'arrow-left' : 'house'} size={20} color={color} />
      <Text style={[styles.label, { color }]}>{label}</Text>
    </Pressable>
  );
}

export const detailScreenOptions =
  Platform.OS === 'web'
    ? { headerLeft: (p: Props) => <HeaderBackOrHome {...p} /> }
    : { headerLeft: (p: Props) => (p.canGoBack ? null : <HeaderBackOrHome {...p} />), headerBackVisible: true };

/** A role's home: the only thing behind it is `/`, which leads straight back here. */
export const homeScreenOptions = { headerBackVisible: false, headerLeft: () => null, gestureEnabled: false };

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 12 },
  label: { fontSize: 16, fontWeight: 600 },
});
