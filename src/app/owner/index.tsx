import { useState } from 'react';

import { ChecklistsTab } from '@/components/owner/checklists-tab';
import { ClientsTab } from '@/components/owner/clients-tab';
import { ScheduleTab } from '@/components/owner/schedule-tab';
import { TeamTab } from '@/components/owner/team-tab';
import { TimesheetView } from '@/components/timesheet-view';
import { Chips } from '@/components/ui';
import { View, StyleSheet } from 'react-native';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Tab = 'schedule' | 'clients' | 'hours' | 'team' | 'checklists';

const TABS = [
  { value: 'schedule', label: 'Schedule' },
  { value: 'clients', label: 'Clients' },
  { value: 'hours', label: 'Hours' },
  { value: 'team', label: 'Team' },
  { value: 'checklists', label: 'Checklists' },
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
        {tab === 'schedule' && <ScheduleTab />}
        {tab === 'clients' && <ClientsTab />}
        {tab === 'hours' && <TimesheetView mode="owner" />}
        {tab === 'team' && <TeamTab />}
        {tab === 'checklists' && <ChecklistsTab />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  tabs: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two },
});
