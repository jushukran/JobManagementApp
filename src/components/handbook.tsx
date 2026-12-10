import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Card, Icon, Screen, type IconName } from '@/components/ui';
import { HANDBOOK } from '@/content/cleaning-guide';
import { useTheme } from '@/hooks/use-theme';

/** The house cleaning standard, readable offline (it's bundled with the app, not loaded). */
export function Handbook() {
  const theme = useTheme();
  return (
    <Screen>
      <ThemedText type="subtitle">Cleaner handbook</ThemedText>
      <ThemedText themeColor="textSecondary">How we clean: the kit, the order and which product goes where.</ThemedText>
      {HANDBOOK.map((section) => (
        <Card key={section.title}>
          <View style={styles.head}>
            <View style={[styles.iconWrap, { backgroundColor: theme.tintSoft }]}>
              <Icon name={section.icon as IconName} size={18} color={theme.tint} />
            </View>
            <ThemedText type="smallBold" style={styles.title}>
              {section.title}
            </ThemedText>
          </View>
          {section.points.map((point) => (
            <View key={point} style={styles.point}>
              <View style={[styles.bullet, { backgroundColor: theme.tint }]} />
              <ThemedText type="small" style={styles.flex}>
                {point}
              </ThemedText>
            </View>
          ))}
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 4 },
  iconWrap: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 16, lineHeight: 22 },
  point: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  bullet: { width: 6, height: 6, borderRadius: 3, marginTop: 7 },
});
