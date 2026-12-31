import { ThemedText } from '@/components/themed-text';
import { TwoStepCard } from '@/components/two-step';
import { Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';

/** Every role's own sign-in settings, from the account menu. */
export default function Security() {
  const { profile, session } = useAuth();
  return (
    <Screen>
      <ThemedText type="smallBold">Signed in as {profile?.email ?? session?.user.email}</ThemedText>
      <TwoStepCard />
    </Screen>
  );
}
