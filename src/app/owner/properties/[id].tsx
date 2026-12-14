import * as Location from 'expo-location';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, View } from 'react-native';

import { EMPTY_HOUSEHOLD, HouseholdFields, pickHousehold } from '@/components/household';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, ConfirmButton, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDistance, getFix, mapsUrl } from '@/lib/location';
import {
  DEFAULT_PHOTO_RULE,
  fromTristate,
  KIND_OPTIONS,
  PHOTO_OPTIONS,
  toTristate,
  TRISTATE_OPTIONS,
  type Tristate,
} from '@/lib/property-info';
import { supabase } from '@/lib/supabase';
import type { PhotoRule, Property, PropertyKind } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

const RADII = [
  { value: 75, label: '75 m' },
  { value: 150, label: '150 m' },
  { value: 300, label: '300 m' },
  { value: 500, label: '500 m' },
] as const;

/** Text field → number, or null when blank. NaN marks invalid input. */
const parseCoord = (s: string) => (s.trim() === '' ? null : Number(s.trim()));

export default function EditProperty() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const theme = useTheme();

  const [label, setLabel] = useState('');
  const [address, setAddress] = useState('');
  const [accessNotes, setAccessNotes] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [radius, setRadius] = useState<number>(150);
  const [kind, setKind] = useState<PropertyKind>('home');
  const [photoRule, setPhotoRule] = useState<PhotoRule>('none');
  const [arrivalGuide, setArrivalGuide] = useState('');
  const [vacuum, setVacuum] = useState<Tristate>('unknown');
  const [mop, setMop] = useState<Tristate>('unknown');
  const [keyRequired, setKeyRequired] = useState(false);
  const [household, setHousehold] = useState(EMPTY_HOUSEHOLD);
  const [locating, setLocating] = useState<'gps' | 'geocode' | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const { data, error: loadError, loading } = useLoad(async () => {
    const p = must(await supabase.from('properties').select('*').eq('id', id).single()) as Property;
    setLabel(p.label);
    setAddress(p.address);
    setAccessNotes(p.access_notes ?? '');
    setLat(p.latitude?.toString() ?? '');
    setLng(p.longitude?.toString() ?? '');
    setRadius(p.geofence_m);
    setKind(p.kind);
    setPhotoRule(p.photo_rule);
    setArrivalGuide(p.arrival_guide ?? '');
    setVacuum(toTristate(p.client_vacuum));
    setMop(toTristate(p.client_mop));
    setKeyRequired(p.key_required);
    setHousehold(pickHousehold(p));
    return p;
  }, [id]);

  const latN = parseCoord(lat);
  const lngN = parseCoord(lng);
  const coordsValid =
    (latN === null && lngN === null) ||
    (latN !== null && lngN !== null && Math.abs(latN) <= 90 && Math.abs(lngN) <= 180);

  async function useCurrentLocation() {
    setLocating('gps');
    setError(null);
    setNotice(null);
    const { fix, error } = await getFix();
    setLocating(null);
    if (!fix) {
      setError(error);
      return;
    }
    setLat(fix.lat.toFixed(6));
    setLng(fix.lng.toFixed(6));
    setNotice(`Set from your location${fix.accuracy ? ` (±${formatDistance(fix.accuracy)})` : ''}. Save to keep it.`);
  }

  async function lookUpAddress() {
    setLocating('geocode');
    setError(null);
    setNotice(null);
    try {
      // Android's geocoder needs location permission; iOS ignores this.
      await Location.requestForegroundPermissionsAsync();
      const results = await Location.geocodeAsync(address);
      if (results.length === 0) {
        setError('No match for that address. Try adding the city, or use your current location on site.');
      } else {
        setLat(results[0].latitude.toFixed(6));
        setLng(results[0].longitude.toFixed(6));
        setNotice('Found the address. Check the map link, then save.');
      }
    } catch (e) {
      console.error('[property] geocode failed', e);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLocating(null);
    }
  }

  async function remove() {
    setDeleting(true);
    setDeleteError(null);
    const { error } = await supabase.rpc('delete_property', { p_id: id });
    setDeleting(false);
    if (error) {
      console.error('[property] delete_property failed', error);
      setDeleteError(error.message);
      return;
    }
    router.back();
  }

  async function save() {
    setBusy(true);
    setError(null);
    const { error } = await supabase
      .from('properties')
      .update({
        label: label.trim() || 'Home',
        address: address.trim(),
        access_notes: accessNotes.trim() || null,
        latitude: latN,
        longitude: lngN,
        geofence_m: radius,
        kind,
        photo_rule: photoRule,
        arrival_guide: arrivalGuide.trim() || null,
        client_vacuum: fromTristate(vacuum),
        client_mop: fromTristate(mop),
        key_required: keyRequired,
        ...household,
      })
      .eq('id', id);
    setBusy(false);
    if (error) {
      console.error('[property] save failed', error);
      setError(error.message);
      return;
    }
    router.back();
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{loadError ?? 'Property not found.'}</ErrorText>}</Screen>;
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: data.label }} />
      <Field label="Label" value={label} onChangeText={setLabel} />
      <Field label="Address" value={address} onChangeText={setAddress} />
      <Field
        label="Access notes"
        value={accessNotes}
        onChangeText={setAccessNotes}
        multiline
        hint="Lockbox and alarm codes. Only you and the assigned cleaner see these."
      />

      <Heading>Type and photos</Heading>
      <Chips
        options={KIND_OPTIONS}
        value={kind}
        onChange={(k) => {
          setKind(k);
          setPhotoRule(DEFAULT_PHOTO_RULE[k]);
        }}
      />
      <ThemedText type="small" themeColor="textSecondary">
        Photos
      </ThemedText>
      <Chips options={PHOTO_OPTIONS} value={photoRule} onChange={setPhotoRule} />
      <ThemedText type="small" themeColor="textSecondary">
        {photoRule === 'none'
          ? 'Cleaners can’t take photos here. Homes default to this; change it only if the client agrees.'
          : photoRule === 'required'
            ? 'Cleaners must add an after photo before they can complete the job.'
            : 'Cleaners may add before, after and issue photos.'}
        {photoRule === 'none' ? '' : ' Photos are kept 30 days (90 for commercial, Airbnb or reported problems).'}
      </ThemedText>

      <Heading>Arrival guide</Heading>
      <Field
        label="How to get there and get in"
        value={arrivalGuide}
        onChangeText={setArrivalGuide}
        multiline
        placeholder="Parking, which entrance, buzzer, where the lockbox is…"
        hint="Shown to the cleaner before they leave for the job."
      />

      <Heading>On site</Heading>
      <ThemedText type="small" themeColor="textSecondary">
        Client has a vacuum
      </ThemedText>
      <Chips options={TRISTATE_OPTIONS} value={vacuum} onChange={setVacuum} />
      <ThemedText type="small" themeColor="textSecondary">
        Client has a mop and bucket
      </ThemedText>
      <Chips options={TRISTATE_OPTIONS} value={mop} onChange={setMop} />
      <ThemedText type="small" themeColor="textSecondary">
        Key needed (pick up at the office)
      </ThemedText>
      <Chips
        options={[
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
        ]}
        value={keyRequired ? 'yes' : 'no'}
        onChange={(v) => setKeyRequired(v === 'yes')}
      />
      <Heading>Pets and children</Heading>
      <HouseholdFields value={household} onChange={setHousehold} />

      {data.client_instructions ? (
        <>
          <Heading>From the client</Heading>
          <Card>
            <ThemedText type="small">{data.client_instructions}</ThemedText>
          </Card>
        </>
      ) : null}

      <Heading>Check-in location</Heading>
      <ThemedText type="small" themeColor="textSecondary">
        Cleaners must be within the radius below to check in or out. Without a location, check-ins are recorded but
        can&apos;t be verified.
      </ThemedText>
      <Card>
        {latN !== null && lngN !== null && coordsValid ? (
          <Pressable accessibilityRole="link" onPress={() => Linking.openURL(mapsUrl(latN, lngN))}>
            <ThemedText style={{ color: theme.tint }}>
              {latN.toFixed(5)}, {lngN.toFixed(5)} · view on map
            </ThemedText>
          </Pressable>
        ) : (
          <ThemedText themeColor="warning">No location set</ThemedText>
        )}
      </Card>
      <View style={styles.row}>
        {Platform.OS !== 'web' && (
          <View style={styles.flex}>
            <Button
              title="Look up address"
              variant="secondary"
              disabled={!address.trim() || locating !== null}
              busy={locating === 'geocode'}
              onPress={lookUpAddress}
            />
          </View>
        )}
        <View style={styles.flex}>
          <Button
            title="Use my location"
            variant="secondary"
            disabled={locating !== null}
            busy={locating === 'gps'}
            onPress={useCurrentLocation}
          />
        </View>
      </View>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Field label="Latitude" value={lat} onChangeText={setLat} keyboardType="numbers-and-punctuation" autoCapitalize="none" />
        </View>
        <View style={styles.flex}>
          <Field label="Longitude" value={lng} onChangeText={setLng} keyboardType="numbers-and-punctuation" autoCapitalize="none" />
        </View>
      </View>
      {!coordsValid ? <ErrorText>Enter both latitude and longitude as decimal degrees, or clear both.</ErrorText> : null}

      <ThemedText type="small" themeColor="textSecondary">
        Radius
      </ThemedText>
      <Chips options={RADII} value={radius} onChange={setRadius} />

      {notice ? <ThemedText type="small">{notice}</ThemedText> : null}
      <ErrorText>{error}</ErrorText>
      <Button title="Save property" disabled={!address.trim() || !coordsValid || deleting} busy={busy} onPress={save} />

      <Heading>Delete</Heading>
      <ThemedText type="small" themeColor="textSecondary">
        Only a property with no jobs can be deleted; its schedules go with it.
      </ThemedText>
      <ConfirmButton
        title="Delete property"
        effect={`Delete ${data.label} (${data.address}) and its schedules? This can’t be undone.`}
        busy={deleting}
        onConfirm={remove}
      />
      <ErrorText>{deleteError}</ErrorText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: Spacing.two },
});
