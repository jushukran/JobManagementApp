import { useState } from 'react';
import { Linking } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Heading, Notice, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { copyText, SUPPORT, supportDetails } from '@/lib/support';

/** Help for every role, and for people who can't sign in: open to signed-out visitors, so it reads nothing private. */
export default function Help() {
  const { session, profile, org } = useAuth();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const role = session ? profile?.role : undefined;
  const details = supportDetails(session ? (org?.id ?? null) : null);

  async function copy() {
    setCopied(false);
    setError(null);
    try {
      await copyText(details.map((d) => `${d.label}: ${d.value}`).join('\n'));
      setCopied(true);
    } catch (e) {
      console.error('[help] copying details failed', e);
      setError("Couldn't copy. Select the details above and copy them by hand.");
    }
  }

  async function writeTo(email: string) {
    setError(null);
    try {
      await Linking.openURL(`mailto:${email}`);
    } catch (e) {
      console.error('[help] opening the mail app failed', e);
      setError(`Couldn't open a mail app. Write to ${email}.`);
    }
  }

  return (
    <Screen>
      {role !== 'owner' ? (
        <>
          <Heading>Jobs, pay and invoices</Heading>
          <Card>
            <ThemedText type="smallBold">
              {role === 'cleaner' || role === 'client'
                ? `Ask ${org?.name ?? 'your cleaning company'} first`
                : 'Ask your cleaning company first'}
            </ThemedText>
            <ThemedText type="small">
              {role === 'cleaner'
                ? 'They set your jobs, hours and pay, and they can answer or fix it. App support can’t change them.'
                : role === 'client'
                  ? 'They book your cleanings and send your quotes and invoices, and they can answer or fix it. App support can’t change them.'
                  : 'If you clean for a company or book with one, it looks after your jobs, pay and invoices, and it can check which email it has for you. App support can’t change them.'}
            </ThemedText>
          </Card>
        </>
      ) : null}

      <Heading>Help with the app</Heading>
      <Card>
        <ThemedText type="small">
          {session
            ? 'For the app itself: something doesn’t open, save or look right.'
            : 'For the app itself: you can’t sign in, or something doesn’t open or look right.'}
        </ThemedText>
        {SUPPORT.email ? (
          <>
            <ThemedText type="smallBold" selectable>
              {SUPPORT.email}
            </ThemedText>
            {SUPPORT.replyTime ? <ThemedText type="small">We aim to answer {SUPPORT.replyTime}.</ThemedText> : null}
            <Button title="Email support" icon="mail" onPress={() => writeTo(SUPPORT.email!)} />
          </>
        ) : (
          <Notice tone="neutral">The support address isn&apos;t set up yet. It will be shown here.</Notice>
        )}
      </Card>

      <Heading>Details for support</Heading>
      <Card>
        <ThemedText type="small" themeColor="textSecondary">
          Add these to your message. They hold no names, amounts or passwords.
        </ThemedText>
        {details.map((d) => (
          <ThemedText key={d.label} type="small" selectable>
            {d.label}: {d.value}
          </ThemedText>
        ))}
        <Button title="Copy details for support" icon="copy" variant="secondary" onPress={copy} />
        {copied ? <Notice tone="success">Copied. Paste it into your message.</Notice> : null}
      </Card>
      <ErrorText>{error}</ErrorText>
      <ThemedText type="small" themeColor="textSecondary">
        Never send anyone your password or a sign-in code. Support will never ask for them.
      </ThemedText>
    </Screen>
  );
}
