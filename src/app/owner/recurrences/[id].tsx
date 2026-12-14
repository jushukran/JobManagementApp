import { useLocalSearchParams } from 'expo-router';

import { RecurrenceEditor } from '@/components/owner/recurrence-editor';

export default function EditRecurrence() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RecurrenceEditor editId={id} />;
}
