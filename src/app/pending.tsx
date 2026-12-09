import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, ErrorText, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';

export default function Pending() {
  const { session, profile, profileError, refreshProfile, signOut } = useAuth();
  const [checking, setChecking] = useState(false);

  return (
    <Screen>
      <ThemedText type="smallBold">Signed in as {profile?.email ?? session?.user.email}</ThemedText>
      <ThemedText>
        Your account is waiting for the owner to give you access. Once they do, tap “Check again”.
      </ThemedText>
      <ErrorText>{profileError ? `Couldn't load your profile: ${profileError}` : null}</ErrorText>
      <Button
        title="Check again"
        busy={checking}
        onPress={async () => {
          setChecking(true);
          await refreshProfile();
          setChecking(false);
        }}
      />
      <Button title="Sign out" variant="secondary" onPress={signOut} />
    </Screen>
  );
}
