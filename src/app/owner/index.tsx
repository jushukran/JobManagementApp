import { Stack } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Handbook } from '@/components/handbook';
import { ChecklistsTab } from '@/components/owner/checklists-tab';
import { ClientsTab } from '@/components/owner/clients-tab';
import { InsightsTab } from '@/components/owner/insights-tab';
import { MoneyTab } from '@/components/owner/money-tab';
import { RequestsTab } from '@/components/owner/requests-tab';
import { ScheduleTab } from '@/components/owner/schedule-tab';
import { SettingsTab } from '@/components/owner/settings-tab';
import { TeamTab } from '@/components/owner/team-tab';
import { ThemedText } from '@/components/themed-text';
import { TimesheetView } from '@/components/timesheet-view';
import { Card, Icon, Screen, TabBar, type IconName, type TabItem } from '@/components/ui';
import { SubscriptionBanner } from '@/components/subscription';
import { Brand } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useLoad } from '@/lib/use-load';

type MainTab = 'schedule' | 'requests' | 'clients' | 'money' | 'more';
type MoreTab = 'insights' | 'hours' | 'team' | 'checklists' | 'handbook' | 'settings';

const MORE: readonly { value: MoreTab; label: string; icon: IconName; detail: string }[] = [
  { value: 'insights', label: 'Insights', icon: 'chart-column', detail: 'Revenue, profit drivers, jobs and cleaners' },
  { value: 'hours', label: 'Hours', icon: 'clock', detail: 'Check-ins, timesheets and corrections' },
  { value: 'team', label: 'Team', icon: 'users-round', detail: 'Cleaners, roles and pay rates' },
  { value: 'checklists', label: 'Checklists', icon: 'list-checks', detail: 'Reusable cleaning checklists' },
  { value: 'handbook', label: 'Cleaner handbook', icon: 'book-open', detail: 'The kit, the order and which product where' },
  { value: 'settings', label: 'Settings', icon: 'settings', detail: 'Business details, payments, agreement' },
];

const TITLES: Record<MainTab, string> = {
  schedule: 'Schedule',
  requests: 'Requests',
  clients: 'Clients',
  money: 'Money',
  more: 'More',
};

export default function OwnerHome() {
  const theme = useTheme();
  const { org } = useAuth();
  const [tab, setTab] = useState<MainTab>('schedule');
  const [more, setMore] = useState<MoreTab | null>(null);

  const openRequests = useLoad(async () => {
    const { count, error } = await supabase
      .from('booking_requests')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'new');
    if (error) throw new Error(error.message);
    return count ?? 0;
  }, [tab]);

  const items: readonly TabItem<MainTab>[] = [
    { value: 'schedule', label: 'Schedule', icon: 'calendar-days' },
    { value: 'requests', label: 'Requests', icon: 'inbox', badge: openRequests.data ?? 0 },
    { value: 'clients', label: 'Clients', icon: 'users' },
    { value: 'money', label: 'Money', icon: 'circle-dollar-sign' },
    { value: 'more', label: 'More', icon: 'ellipsis' },
  ];

  const sub = tab === 'more' && more ? MORE.find((m) => m.value === more) : undefined;

  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <Stack.Screen
        options={{
          title: sub ? sub.label : tab === 'schedule' ? (org?.name ?? Brand.name) : TITLES[tab],
          headerLeft: sub
            ? () => (
                <Pressable accessibilityRole="button" accessibilityLabel="Back to More" onPress={() => setMore(null)} style={styles.back}>
                  <Icon name="chevron-left" size={22} color={theme.onHeader} />
                  <ThemedText style={{ color: theme.onHeader }}>More</ThemedText>
                </Pressable>
              )
            : () => null,
        }}
      />
      <SubscriptionBanner />
      <View style={styles.flex}>
        {tab === 'schedule' && <ScheduleTab onOpenRequests={() => setTab('requests')} />}
        {tab === 'requests' && <RequestsTab />}
        {tab === 'clients' && <ClientsTab />}
        {tab === 'money' && <MoneyTab />}
        {tab === 'more' && !more && <MoreMenu onOpen={setMore} />}
        {tab === 'more' && more === 'insights' && <InsightsTab />}
        {tab === 'more' && more === 'hours' && <TimesheetView mode="owner" />}
        {tab === 'more' && more === 'team' && <TeamTab />}
        {tab === 'more' && more === 'checklists' && <ChecklistsTab />}
        {tab === 'more' && more === 'handbook' && <Handbook />}
        {tab === 'more' && more === 'settings' && <SettingsTab />}
      </View>
      <TabBar
        items={items}
        value={tab}
        onChange={(t) => {
          if (t === 'more') setMore(null);
          setTab(t);
        }}
      />
    </View>
  );
}

function MoreMenu({ onOpen }: { onOpen: (t: MoreTab) => void }) {
  const theme = useTheme();
  return (
    <Screen>
      {MORE.map((m) => (
        <Card key={m.value} onPress={() => onOpen(m.value)}>
          <View style={styles.row}>
            <View style={[styles.iconWrap, { backgroundColor: theme.tintSoft }]}>
              <Icon name={m.icon} size={20} color={theme.tint} />
            </View>
            <View style={styles.flex}>
              <ThemedText type="smallBold">{m.label}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {m.detail}
              </ThemedText>
            </View>
            <Icon name="chevron-right" size={20} color={theme.textSecondary} />
          </View>
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconWrap: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  back: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingRight: 12 },
});
