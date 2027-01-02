import { Redirect, router, useFocusEffect, useNavigation, type Href } from 'expo-router';
import { useCallback } from 'react';

import { Landing } from '@/components/landing';
import { Loading } from '@/components/ui';
import { useAuth } from '@/lib/auth';

/** To a role's home. After a sign-in this page is there twice: step back to the first, or it stays in the Back list. */
function GoHome({ href }: { href: Href }) {
  const navigation = useNavigation();
  useFocusEffect(
    useCallback(() => {
      if (navigation.getState()?.routes.at(-2)?.name === 'index') router.back();
      else router.replace(href);
    }, [navigation, href]),
  );
  return null;
}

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
      return <GoHome href="/owner" />;
    case 'cleaner':
      return <GoHome href="/cleaner" />;
    case 'client':
      return <GoHome href="/client" />;
    default:
      return <GoHome href="/pending" />;
  }
}
