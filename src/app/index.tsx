import { Redirect } from 'expo-router';

import { useAuth } from '@/lib/auth';

export default function Index() {
  const { session, profile } = useAuth();
  if (!session) return <Redirect href="/sign-in" />;
  switch (profile?.role) {
    case 'owner':
      return <Redirect href="/owner" />;
    case 'cleaner':
      return <Redirect href="/cleaner" />;
    case 'client':
      return <Redirect href="/client" />;
    default:
      return <Redirect href="/pending" />;
  }
}
