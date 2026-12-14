import { useLocalSearchParams } from 'expo-router';

import { RecurrenceEditor, type RecurrencePrefill } from '@/components/owner/recurrence-editor';

export default function NewRecurrence() {
  // requestId and the prefill values come from a booking request (owner/requests/[id]).
  const params = useLocalSearchParams<RecurrencePrefill>();
  return <RecurrenceEditor prefill={params} />;
}
