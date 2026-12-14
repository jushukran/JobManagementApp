import { Redirect } from 'expo-router';

import { Landing } from '@/components/landing';
import { useAuth } from '@/lib/auth';

export default function Index() {
  const { session, profile, memberships } = useAuth();
  if (!session) return <Landing />;
  // Signed up from "Start free trial" and not part of any business yet: set one up first.
  if (
    session.user.user_metadata?.intent === 'business' &&
    memberships.every((m) => m.role === 'pending')
  ) {
    return <Redirect href="/new-business" />;
  }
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
