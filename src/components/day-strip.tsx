import { useEffect, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';

import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { localDateKey, WEEKDAYS } from '@/lib/format';

const CELL_WIDTH = 56;
const CELL_GAP = 8;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * A horizontal row of days to pick from, each with its visit count. Scrolls so the selected day is in view.
 * Keys are local calendar dates (localDateKey), matching how job lists group visits.
 */
export function DayStrip({
  days,
  selected,
  counts,
  onSelect,
}: {
  days: Date[];
  selected: string;
  counts: Record<string, number>;
  onSelect: (key: string) => void;
}) {
  const theme = useTheme();
  const scroller = useRef<ScrollViewInstance>(null);
  const todayKey = localDateKey(new Date());
  const selectedIndex = days.findIndex((d) => localDateKey(d) === selected);

  useEffect(() => {
    if (selectedIndex < 0) return;
    // Keep one day of context to the left of the selected one.
    scroller.current?.scrollTo({ x: Math.max(0, (selectedIndex - 1) * (CELL_WIDTH + CELL_GAP)), animated: true });
  }, [selectedIndex]);

  return (
    <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
      {days.map((d, i) => {
        const key = localDateKey(d);
        const isSelected = key === selected;
        const isToday = key === todayKey;
        const count = counts[key] ?? 0;
        const showMonth = i === 0 || d.getDate() === 1;
        const fg = isSelected ? theme.onPrimary : theme.text;
        return (
          <View key={key} style={styles.column}>
            <Text style={[styles.month, { color: theme.textSecondary }]}>{showMonth ? MONTHS[d.getMonth()] : ' '}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              aria-pressed={isSelected}
              accessibilityLabel={`${WEEKDAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()}${isToday ? ', today' : ''}, ${count} visit${count === 1 ? '' : 's'}`}
              onPress={() => onSelect(key)}
              style={({ pressed }) => [
                styles.cell,
                {
                  backgroundColor: isSelected ? theme.primary : theme.surface,
                  borderColor: isSelected ? theme.primary : isToday ? theme.tint : theme.border,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}>
              <Text style={[styles.weekday, { color: isSelected ? theme.onPrimary : theme.textSecondary }]}>
                {isToday ? 'Today' : WEEKDAYS[d.getDay()]}
              </Text>
              <Text style={[styles.date, { color: fg }]}>{d.getDate()}</Text>
              <View style={styles.countRow}>
                {count > 0 ? (
                  <Text style={[styles.count, { color: isSelected ? theme.onPrimary : theme.tint }]}>
                    {count > 9 ? '9+' : count}
                  </Text>
                ) : (
                  <View style={[styles.none, { backgroundColor: isSelected ? theme.onPrimary : theme.border }]} />
                )}
              </View>
            </Pressable>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { gap: CELL_GAP, paddingVertical: 2, paddingRight: Spacing.three },
  column: { width: CELL_WIDTH, gap: 2 },
  month: { fontSize: 11, lineHeight: 14, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5 },
  cell: { borderRadius: Radius.md, borderWidth: 1.5, paddingVertical: 8, alignItems: 'center', gap: 2 },
  weekday: { fontSize: 11, lineHeight: 14, fontWeight: 600 },
  date: { fontSize: 20, lineHeight: 24, fontWeight: 800 },
  countRow: { height: 16, alignItems: 'center', justifyContent: 'center' },
  count: { fontSize: 12, lineHeight: 16, fontWeight: 800 },
  none: { width: 4, height: 4, borderRadius: 2 },
});
