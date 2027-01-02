import { useState } from 'react';

import { AccessLogCard } from '@/components/owner/access-log';
import { ThemedText } from '@/components/themed-text';
import { TwoStepCard } from '@/components/two-step';
import { Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';

/** Every role's own sign-in settings, from the account menu; the owner's access log below them. */
export default function Security() {
  const { profile, session } = useAuth();
  const [changes, setChanges] = useState(0);
  return (
    <Screen>
      <ThemedText type="smallBold">Signed in as {profile?.email ?? session?.user.email}</ThemedText>
      <TwoStepCard onChanged={() => setChanges((n) => n + 1)} />
      {profile?.role === 'owner' ? <AccessLogCard version={changes} /> : null}
    </Screen>
  );
}
