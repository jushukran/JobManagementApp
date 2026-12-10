import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { EMPTY_HOUSEHOLD, householdAnswered, householdArgs, HouseholdFields } from '@/components/household';
import { Button, Card, Chips, ErrorText, Field, Heading } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { addDays, isValidDate, localDateKey } from '@/lib/format';
import { FREQUENCY_OPTIONS, SERVICE_OPTIONS, WINDOW_OPTIONS } from '@/lib/requests';
import { supabase } from '@/lib/supabase';
import type { Property, RecurrenceFreq, ServiceType, TimeWindow } from '@/lib/types';

type Props = {
  /** Client: their properties to choose from. Prospect (no client record yet): omit. */
  properties?: Pick<Property, 'id' | 'label' | 'address'>[];
  defaultName?: string | null;
  onSubmitted: () => Promise<void> | void;
  onCancel?: () => void;
};

const NEW_ADDRESS = 'new';

export function BookingForm({ properties, defaultName, onSubmitted, onCancel }: Props) {
  const isClient = properties !== undefined;
  const [propertyId, setPropertyId] = useState<string>(properties?.[0]?.id ?? NEW_ADDRESS);
  const [address, setAddress] = useState('');
  const [name, setName] = useState(defaultName ?? '');
  const [phone, setPhone] = useState('');
  const [service, setService] = useState<ServiceType>('standard');
  const [frequency, setFrequency] = useState<RecurrenceFreq | ''>('');
  const [date, setDate] = useState(localDateKey(addDays(new Date(), 2)));
  const [timeWindow, setTimeWindow] = useState<TimeWindow>('any');
  const [altDate, setAltDate] = useState('');
  const [message, setMessage] = useState('');
  const [household, setHousehold] = useState(EMPTY_HOUSEHOLD);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const usingAddress = !isClient || propertyId === NEW_ADDRESS;
  const today = localDateKey(new Date());
  const dateOk = date.trim() === '' || (isValidDate(date) && date >= today);
  const altOk = altDate.trim() === '' || (isValidDate(altDate) && altDate >= today);
  const valid =
    dateOk && altOk && (!usingAddress || address.trim().length > 0) && (isClient || name.trim().length > 0);

  async function submit() {
    setBusy(true);
    setError(null);
    const { data: requestId, error } = await supabase.rpc('submit_booking_request', {
      p_property_id: usingAddress ? null : propertyId,
      p_address: usingAddress ? address : null,
      p_contact_name: name,
      p_contact_phone: phone,
      p_service: service,
      p_frequency: frequency || null,
      p_preferred_date: date.trim() || null,
      p_time_window: timeWindow,
      p_alternate_date: altDate.trim() || null,
      p_message: message,
    });
    if (error) {
      setBusy(false);
      console.error('[booking] submit failed', error);
      setError(error.message);
      return;
    }
    if (householdAnswered(household)) {
      const { error: householdError } = await supabase.rpc('set_request_household', {
        p_request_id: requestId as string,
        ...householdArgs(household),
      });
      // The request itself went through; the pets/children answers can be given again later.
      if (householdError) console.error('[booking] saving pets and children failed', householdError);
    }
    setBusy(false);
    await onSubmitted();
  }

  return (
    <Card>
      <ThemedText type="smallBold">Request a cleaning</ThemedText>

      <Heading>Where</Heading>
      {isClient && (
        <Chips
          options={[
            ...properties.map((p) => ({ value: p.id, label: `${p.label} · ${p.address}` })),
            { value: NEW_ADDRESS, label: 'Another address' },
          ]}
          value={propertyId}
          onChange={setPropertyId}
        />
      )}
      {usingAddress && <Field label="Address" value={address} onChangeText={setAddress} placeholder="Street, city" />}
      {!isClient && (
        <View style={styles.row}>
          <View style={styles.flex}>
            <Field label="Your name" value={name} onChangeText={setName} autoComplete="name" />
          </View>
          <View style={styles.flex}>
            <Field label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" />
          </View>
        </View>
      )}

      <Heading>What</Heading>
      <Chips options={SERVICE_OPTIONS} value={service} onChange={setService} />
      <Chips options={FREQUENCY_OPTIONS} value={frequency} onChange={setFrequency} />

      <Heading>When</Heading>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Field label="Preferred date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" autoCapitalize="none" />
        </View>
        <View style={styles.flex}>
          <Field label="Or (optional)" value={altDate} onChangeText={setAltDate} placeholder="YYYY-MM-DD" autoCapitalize="none" />
        </View>
      </View>
      <Chips options={WINDOW_OPTIONS} value={timeWindow} onChange={setTimeWindow} />
      {!dateOk || !altOk ? <ErrorText>Dates as YYYY-MM-DD, today or later.</ErrorText> : null}

      <Heading>Pets and children</Heading>
      <HouseholdFields value={household} onChange={setHousehold} />

      <Field
        label="Anything else we should know?"
        value={message}
        onChangeText={setMessage}
        multiline
        placeholder="Size of home, parking, access…"
      />
      <ErrorText>{error}</ErrorText>
      <Button title="Send request" disabled={!valid} busy={busy} onPress={submit} />
      {onCancel ? <Button title="Cancel" variant="secondary" onPress={onCancel} /> : null}
      <ThemedText type="small" themeColor="textSecondary">
        This is a request, not a confirmed booking. You&apos;ll see the reply here.
      </ThemedText>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: Spacing.two },
});
