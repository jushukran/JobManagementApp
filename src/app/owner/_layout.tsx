import { Stack } from 'expo-router';

import { accountHeaderRight } from '@/components/account-button';
import { detailScreenOptions } from '@/components/header-home';
import { useStackOptions } from '@/hooks/use-stack-options';

export default function OwnerLayout() {
  return (
    <Stack screenOptions={{ ...useStackOptions(), ...detailScreenOptions }}>
      <Stack.Screen name="index" options={{ title: 'JobOps', headerLeft: () => null, headerRight: accountHeaderRight }} />
      <Stack.Screen name="clients/new" options={{ title: 'New client', presentation: 'modal' }} />
      <Stack.Screen name="clients/[id]" options={{ title: 'Client' }} />
      <Stack.Screen name="clients/edit" options={{ title: 'Edit client', presentation: 'modal' }} />
      <Stack.Screen name="properties/new" options={{ title: 'New property', presentation: 'modal' }} />
      <Stack.Screen name="properties/[id]" options={{ title: 'Property' }} />
      <Stack.Screen name="time-entries/[id]" options={{ title: 'Time entry' }} />
      <Stack.Screen name="time-entries/new" options={{ title: 'Add time', presentation: 'modal' }} />
      <Stack.Screen name="new-document" options={{ presentation: 'modal' }} />
      <Stack.Screen name="requests/[id]" options={{ title: 'Request' }} />
      <Stack.Screen name="pay/new" options={{ title: 'New pay statement', presentation: 'modal' }} />
      <Stack.Screen name="jobs/new" options={{ title: 'New job', presentation: 'modal' }} />
      <Stack.Screen name="recurrences/new" options={{ title: 'Recurring schedule', presentation: 'modal' }} />
      <Stack.Screen name="recurrences/[id]" options={{ title: 'Recurring schedule' }} />
      <Stack.Screen name="templates/[id]" options={{ title: 'Checklist' }} />
    </Stack>
  );
}
