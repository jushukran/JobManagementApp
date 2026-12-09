import { useState } from 'react';

import { ChecklistsTab } from '@/components/owner/checklists-tab';
import { ClientsTab } from '@/components/owner/clients-tab';
import { MoneyTab } from '@/components/owner/money-tab';
import { RequestsTab } from '@/components/owner/requests-tab';
import { ScheduleTab } from '@/components/owner/schedule-tab';
import { SettingsTab } from '@/components/owner/settings-tab';
import { TeamTab } from '@/components/owner/team-tab';
import { TimesheetView } from '@/components/timesheet-view';
import { Chips } from '@/components/ui';
import { View, StyleSheet } from 'react-native';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Tab = 'schedule' | 'requests' | 'clients' | 'hours' | 'money' | 'team' | 'checklists' | 'settings';

const TABS = [
  { value: 'schedule', label: 'Schedule' },
  { value: 'requests', label: 'Requests' },
  { value: 'clients', label: 'Clients' },
  { value: 'hours', label: 'Hours' },
  { value: 'money', label: 'Money' },
  { value: 'team', label: 'Team' },
  { value: 'checklists', label: 'Checklists' },
  { value: 'settings', label: 'Settings' },
] as const;

export default function OwnerHome() {
  const theme = useTheme();
  const [tab, setTab] = useState<Tab>('schedule');
  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <View style={styles.tabs}>
        <Chips options={TABS} value={tab} onChange={setTab} />
      </View>
      <View style={styles.flex}>
        {tab === 'schedule' && <ScheduleTab onOpenRequests={() => setTab('requests')} />}
        {tab === 'requests' && <RequestsTab />}
        {tab === 'clients' && <ClientsTab />}
        {tab === 'hours' && <TimesheetView mode="owner" />}
        {tab === 'money' && <MoneyTab />}
        {tab === 'team' && <TeamTab />}
        {tab === 'checklists' && <ChecklistsTab />}
        {tab === 'settings' && <SettingsTab />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  tabs: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two },
});
