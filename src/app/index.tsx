import { Redirect } from 'expo-router';

import { Landing } from '@/components/landing';
import { Loading } from '@/components/ui';
import { useAuth } from '@/lib/auth';

export default function Index() {
  const { session, needsCode, profile, memberships, profileReady, profileError } = useAuth();
  if (needsCode) return <Redirect href="/sign-in" />;
  if (!session) return <Landing />;
  // Right after sign-in the memberships are still loading; an empty list would look like a new user.
  if (!profileReady) return <Loading />;
  // Signed up from "Start free trial" and not part of any business yet: set one up first.
  if (
    !profileError &&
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
