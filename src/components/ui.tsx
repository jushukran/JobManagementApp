import { Lucide } from '@react-native-vector-icons/lucide';
import { createContext, use, useEffect, useRef, useState, type ComponentProps, type ComponentRef, type PropsWithChildren, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewProps,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Brand, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { STATUS_LABEL } from '@/lib/format';
import type { JobStatus } from '@/lib/types';
import { useTheme } from '@/hooks/use-theme';

export type IconName = ComponentProps<typeof Lucide>['name'];

export function Icon({ name, size = 20, color }: { name: IconName; size?: number; color?: string }) {
  const theme = useTheme();
  return <Lucide name={name} size={size} color={color ?? theme.text} />;
}

/** Scrolls the surrounding KeyboardScroll until the bottom edge of a view is above the keyboard. */
const RevealContext = createContext<(view: ComponentRef<typeof View> | null) => void>(() => {});

/** A scroll view that an AboveKeyboard inside it can move: every Screen, and the sheets. */
export function KeyboardScroll({ children, ...props }: ScrollViewProps) {
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);

  function reveal(view: ComponentRef<typeof View> | null) {
    const keyboard = Platform.OS === 'web' ? undefined : Keyboard.metrics();
    if (!view || !keyboard) return;
    view.measureInWindow((_x, y, _width, height) => {
      const hidden = y + height + Spacing.three - keyboard.screenY;
      if (hidden > 0) scroller.current?.scrollTo({ y: offset.current + hidden });
    });
  }

  return (
    <ScrollView
      {...props}
      ref={scroller}
      scrollEventThrottle={16}
      onScroll={(e) => {
        offset.current = e.nativeEvent.contentOffset.y;
      }}
      keyboardShouldPersistTaps="handled">
      <RevealContext value={reveal}>{children}</RevealContext>
    </ScrollView>
  );
}

export function Screen({
  children,
  refreshing,
  onRefresh,
}: PropsWithChildren<{ refreshing?: boolean; onRefresh?: () => void }>) {
  const theme = useTheme();
  return (
    <KeyboardScroll
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.screen}
      contentInsetAdjustmentBehavior="automatic"
      // iOS: room to scroll what is under the keyboard into view.
      automaticallyAdjustKeyboardInsets
      refreshControl={
        onRefresh ? (
          <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={theme.tint} colors={[theme.primary]} />
        ) : undefined
      }>
      {children}
    </KeyboardScroll>
  );
}

/** A field with its error and button, kept above the keyboard together. For a Screen or sheet with one field: it follows any keyboard. */
export function AboveKeyboard({ children, gap = 6 }: PropsWithChildren<{ gap?: number }>) {
  const reveal = use(RevealContext);
  const view = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => reveal(view.current));
    return () => shown.remove();
  }, [reveal]);
  return (
    <View ref={view} style={{ gap }} onLayout={() => reveal(view.current)}>
      {children}
    </View>
  );
}

export function Heading({ children, right }: PropsWithChildren<{ right?: ReactNode }>) {
  return (
    <View style={styles.headingRow}>
      <ThemedText themeColor="textSecondary" style={styles.heading}>
        {children}
      </ThemedText>
      {right}
    </View>
  );
}

export function Card({ children, onPress, style }: PropsWithChildren<{ onPress?: () => void; style?: ViewStyle }>) {
  const theme = useTheme();
  const body = (pressed: boolean) => [
    styles.card,
    {
      backgroundColor: pressed ? theme.backgroundElement : theme.surface,
      borderColor: theme.border,
      boxShadow: `0 1px 2px ${theme.shadow}, 0 6px 16px ${theme.shadow}`,
    },
    style,
  ];
  if (!onPress) return <View style={body(false)}>{children}</View>;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => body(pressed)}>
      {children}
    </Pressable>
  );
}

type ButtonProps = {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'accent' | 'secondary' | 'danger';
  icon?: IconName;
  disabled?: boolean;
  busy?: boolean;
};

export function Button({ title, onPress, variant = 'primary', icon, disabled, busy }: ButtonProps) {
  const theme = useTheme();
  const { bg, fg, border } = {
    primary: { bg: theme.primary, fg: theme.onPrimary, border: theme.primary },
    accent: { bg: theme.accent, fg: theme.onAccent, border: theme.accent },
    secondary: { bg: theme.surface, fg: theme.text, border: theme.border },
    danger: { bg: theme.danger, fg: theme.surface, border: theme.danger },
  }[variant];
  const inactive = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy }}
      aria-busy={busy}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, borderColor: border, opacity: inactive ? 0.5 : pressed ? 0.85 : 1 },
        pressed && !inactive && styles.pressed,
      ]}>
      {busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <>
          {icon ? <Icon name={icon} size={18} color={fg} /> : null}
          <ThemedText style={[styles.buttonText, { color: fg }]}>{title}</ThemedText>
        </>
      )}
    </Pressable>
  );
}

/** A danger button that asks once more, saying what will happen, before it acts. */
export function ConfirmButton({
  title,
  effect,
  onConfirm,
  busy,
  icon = 'trash-2',
}: {
  title: string;
  effect: string;
  onConfirm: () => void;
  busy?: boolean;
  icon?: IconName;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button title={title} icon={icon} variant="secondary" onPress={() => setAsking(true)} />;
  return (
    <>
      <Notice tone="warning">{effect}</Notice>
      <Button title={title} icon={icon} variant="danger" busy={busy} onPress={onConfirm} />
      <Button title="Keep it" variant="secondary" disabled={busy} onPress={() => setAsking(false)} />
    </>
  );
}

export function Field({ label, hint, ...input }: TextInputProps & { label: string; hint?: string }) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <ThemedText style={styles.label}>{label}</ThemedText>
      <TextInput
        aria-label={label}
        placeholderTextColor={theme.textSecondary}
        {...input}
        onFocus={(e) => {
          setFocused(true);
          input.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          input.onBlur?.(e);
        }}
        style={[
          styles.input,
          {
            color: theme.text,
            backgroundColor: theme.surface,
            borderColor: focused ? theme.tint : theme.border,
          },
          input.multiline && styles.multiline,
          input.style,
        ]}
      />
      {hint ? (
        <ThemedText type="small" themeColor="textSecondary">
          {hint}
        </ThemedText>
      ) : null}
    </View>
  );
}

export function Chips<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.chips}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            aria-pressed={selected}
            onPress={() => onChange(o.value)}
            style={({ pressed }) => [
              styles.chip,
              {
                backgroundColor: selected ? theme.tintSoft : theme.surface,
                borderColor: selected ? theme.tint : theme.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}>
            <ThemedText type={selected ? 'smallBold' : 'small'} style={{ color: selected ? theme.tint : theme.text }}>
              {o.label}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Two to four mutually exclusive views of the same thing (a sliding-pill switch). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const theme = useTheme();
  return (
    <View accessibilityRole="tablist" style={[styles.segmented, { backgroundColor: theme.backgroundElement }]}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            aria-selected={selected}
            onPress={() => onChange(o.value)}
            style={[
              styles.segment,
              selected && { backgroundColor: theme.raised, boxShadow: `0 1px 3px ${theme.shadow}` },
            ]}>
            <ThemedText type="smallBold" style={{ color: selected ? theme.text : theme.textSecondary }}>
              {o.label}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

function useTone(tone: Tone) {
  const theme = useTheme();
  return {
    neutral: { fg: theme.textSecondary, bg: theme.backgroundElement },
    info: { fg: theme.tint, bg: theme.tintSoft },
    success: { fg: theme.success, bg: theme.successSoft },
    warning: { fg: theme.warning, bg: theme.warningSoft },
    danger: { fg: theme.danger, bg: theme.dangerSoft },
  }[tone];
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  const { fg, bg } = useTone(tone);
  return (
    <View style={[styles.badge, { backgroundColor: bg }]}>
      <View style={[styles.dot, { backgroundColor: fg }]} />
      <Text style={[styles.badgeText, { color: fg }]}>{label}</Text>
    </View>
  );
}

const STATUS_TONE: Record<JobStatus, Tone> = {
  scheduled: 'neutral',
  in_progress: 'info',
  completed: 'success',
  cancelled: 'danger',
};

export function StatusBadge({ status }: { status: JobStatus }) {
  return <Badge label={STATUS_LABEL[status]} tone={STATUS_TONE[status]} />;
}

const NOTICE_ICON: Record<Tone, IconName> = {
  neutral: 'info',
  info: 'info',
  success: 'circle-check',
  warning: 'triangle-alert',
  danger: 'circle-alert',
};

/** A tinted message box: confirmations, warnings and errors next to the action they're about. */
export function Notice({ tone = 'info', children }: PropsWithChildren<{ tone?: Tone }>) {
  const { fg, bg } = useTone(tone);
  if (!children) return null;
  return (
    <View style={[styles.notice, { backgroundColor: bg }]} accessibilityRole={tone === 'danger' ? 'alert' : undefined}>
      <Icon name={NOTICE_ICON[tone]} size={18} color={fg} />
      <ThemedText type="small" style={[styles.flex, { color: fg }]}>
        {children}
      </ThemedText>
    </View>
  );
}

export function ErrorText({ children }: PropsWithChildren) {
  return <Notice tone="danger">{children}</Notice>;
}

export function Empty({ children, icon = 'inbox' }: PropsWithChildren<{ icon?: IconName }>) {
  const theme = useTheme();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: theme.tintSoft }]}>
        <Icon name={icon} size={24} color={theme.tint} />
      </View>
      <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
        {children}
      </ThemedText>
    </View>
  );
}

export function Loading() {
  const theme = useTheme();
  return <ActivityIndicator color={theme.tint} style={styles.loading} />;
}

export type TabItem<T extends string> = { value: T; label: string; icon: IconName; badge?: number };

/** Bottom tab bar for the role home screens; the screens switch content by state, not by route. */
export function TabBar<T extends string>({
  items,
  value,
  onChange,
}: {
  items: readonly TabItem<T>[];
  value: T;
  onChange: (v: T) => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.tabBar,
        { backgroundColor: theme.surface, borderTopColor: theme.border, paddingBottom: Math.max(insets.bottom, Spacing.two) },
      ]}>
      <View accessibilityRole="tablist" style={styles.tabBarInner}>
        {items.map((item) => {
          const selected = item.value === value;
          const color = selected ? theme.tint : theme.textSecondary;
          return (
            <Pressable
              key={item.value}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              aria-selected={selected}
              accessibilityLabel={item.badge ? `${item.label}, ${item.badge} new` : item.label}
              onPress={() => onChange(item.value)}
              style={styles.tab}>
              <View style={[styles.tabIcon, selected && { backgroundColor: theme.tintSoft }]}>
                <Icon name={item.icon} size={22} color={color} />
                {item.badge ? (
                  <View style={[styles.tabBadge, { backgroundColor: theme.danger, borderColor: theme.surface }]}>
                    <Text style={[styles.tabBadgeText, { color: theme.surface }]}>{item.badge > 9 ? '9+' : item.badge}</Text>
                  </View>
                ) : null}
              </View>
              <Text style={[styles.tabLabel, { color, fontWeight: selected ? 700 : 500 }]} numberOfLines={1}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** The JobOps mark (clipboard, check, sparkle), the same drawing as assets/images/icon.png (100×100 grid). */
export function BrandMark({ size = 48 }: { size?: number }) {
  const k = size / 100;
  const box = (x: number, y: number, w: number, h: number) => ({
    position: 'absolute' as const,
    left: x * k,
    top: y * k,
    width: w * k,
    height: h * k,
  });
  return (
    <View style={{ width: size, height: size }} accessibilityLabel={`${Brand.name} ${Brand.tagline}`}>
      <View style={[box(22, 18, 56, 72), styles.markFace, { backgroundColor: '#FFFFFF', borderRadius: 9 * k }]}>
        <Lucide name="check" size={40 * k} color={Brand.teal} />
      </View>
      <View style={[box(36, 10, 28, 14), { backgroundColor: Brand.amber, borderRadius: 5 * k }]} />
      <View style={box(70, 68, 24, 24)}>
        <Lucide name="sparkle" size={24 * k} color={Brand.amber} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: 'center' },
  screen: {
    padding: Spacing.three,
    paddingBottom: Spacing.five,
    gap: 12,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: Spacing.three },
  heading: { fontSize: 12, lineHeight: 16, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8 },
  card: { borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: Spacing.three, gap: 6 },
  button: {
    minHeight: 52,
    borderRadius: Radius.pill,
    borderWidth: 1.5,
    paddingHorizontal: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
  },
  buttonText: { fontSize: 16, fontWeight: 700, textAlign: 'center', flexShrink: 1 },
  pressed: { transform: [{ scale: 0.98 }] },
  field: { gap: 6 },
  label: { fontSize: 14, lineHeight: 20, fontWeight: 600 },
  input: { minHeight: 50, borderRadius: Radius.md, borderWidth: 1.5, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  chip: { borderRadius: Radius.pill, borderWidth: 1.5, paddingHorizontal: 14, paddingVertical: 7 },
  segmented: { flexDirection: 'row', borderRadius: Radius.pill, padding: 4, gap: 4 },
  segment: { flex: 1, borderRadius: Radius.pill, paddingVertical: 9, alignItems: 'center' },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: 'flex-start',
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { fontSize: 12, lineHeight: 16, fontWeight: 700 },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: Radius.md, padding: 12 },
  empty: { alignItems: 'center', gap: 12, paddingVertical: Spacing.five, paddingHorizontal: Spacing.four },
  emptyIcon: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  loading: { paddingVertical: Spacing.five },
  tabBar: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  tabBarInner: { flexDirection: 'row', width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center' },
  tab: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 2 },
  tabIcon: { width: 56, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  tabBadge: {
    position: 'absolute',
    top: -2,
    right: 8,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBadgeText: { fontSize: 10, fontWeight: 800 },
  tabLabel: { fontSize: 11, lineHeight: 14 },
  markFace: { alignItems: 'center', justifyContent: 'center' },
});
