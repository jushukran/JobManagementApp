import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Chips, Field } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import type { ChildrenPresence, Household, PetPresence } from '@/lib/types';

export const EMPTY_HOUSEHOLD: Household = {
  dogs: null,
  cats: null,
  other_pets: null,
  pets_during: null,
  pets_notes: null,
  children_home: null,
  children_notes: null,
};

export const pickHousehold = (h: Household): Household => ({
  dogs: h.dogs,
  cats: h.cats,
  other_pets: h.other_pets,
  pets_during: h.pets_during,
  pets_notes: h.pets_notes,
  children_home: h.children_home,
  children_notes: h.children_notes,
});

/** RPC arguments for set_property_household / set_request_household. */
export const householdArgs = (h: Household) => ({
  p_dogs: h.dogs,
  p_cats: h.cats,
  p_other_pets: h.other_pets,
  p_pets_during: h.pets_during,
  p_pets_notes: h.pets_notes,
  p_children_home: h.children_home,
  p_children_notes: h.children_notes,
});

export const householdAnswered = (h: Household) =>
  h.dogs !== null || h.cats !== null || !!h.other_pets || h.children_home !== null;

const COUNTS = [
  { value: 0, label: 'None' },
  { value: 1, label: '1' },
  { value: 2, label: '2' },
  { value: 3, label: '3+' },
] as const;

const DURING: readonly { value: PetPresence; label: string }[] = [
  { value: 'contained', label: 'In a room or crate' },
  { value: 'loose', label: 'Loose in the house' },
  { value: 'outside', label: 'Outside' },
  { value: 'away', label: 'Not home' },
];

const CHILDREN: readonly { value: ChildrenPresence; label: string }[] = [
  { value: 'no', label: 'No' },
  { value: 'sometimes', label: 'Sometimes' },
  { value: 'yes', label: 'Usually' },
];

/** Tap-to-answer pets and children questions; used by the owner, the client and the booking form. */
export function HouseholdFields({ value, onChange }: { value: Household; onChange: (h: Household) => void }) {
  const set = <K extends keyof Household>(k: K) => (v: Household[K]) => onChange({ ...value, [k]: v });
  const hasPets = (value.dogs ?? 0) > 0 || (value.cats ?? 0) > 0 || !!value.other_pets;
  return (
    <View style={styles.gap}>
      <ThemedText type="small" themeColor="textSecondary">
        Dogs
      </ThemedText>
      <Chips options={COUNTS} value={value.dogs === null ? null : Math.min(value.dogs, 3)} onChange={set('dogs')} />
      <ThemedText type="small" themeColor="textSecondary">
        Cats
      </ThemedText>
      <Chips options={COUNTS} value={value.cats === null ? null : Math.min(value.cats, 3)} onChange={set('cats')} />
      <Field
        label="Other pets"
        value={value.other_pets ?? ''}
        onChangeText={(t) => set('other_pets')(t || null)}
        placeholder="e.g. Fish tank, rabbit"
      />
      {hasPets ? (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            During the cleaning, pets are
          </ThemedText>
          <Chips options={DURING} value={value.pets_during} onChange={set('pets_during')} />
          <Field
            label="About the pets"
            value={value.pets_notes ?? ''}
            onChangeText={(t) => set('pets_notes')(t || null)}
            placeholder="e.g. Friendly but jumps. Don't let the cat out."
            multiline
          />
        </>
      ) : null}
      <ThemedText type="small" themeColor="textSecondary">
        Children at home during the cleaning
      </ThemedText>
      <Chips options={CHILDREN} value={value.children_home} onChange={set('children_home')} />
      {value.children_home === 'yes' || value.children_home === 'sometimes' ? (
        <Field
          label="About the children"
          value={value.children_notes ?? ''}
          onChangeText={(t) => set('children_notes')(t || null)}
          placeholder="e.g. Baby naps 1–3, keep the nursery quiet. Close the stair gate."
          multiline
        />
      ) : null}
    </View>
  );
}

/** Warnings when assigned cleaners aren't comfortable with the property's dogs or cats. */
export function petWarnings(
  cleaners: { name: string; ok_with_dogs: boolean; ok_with_cats: boolean }[],
  h: Pick<Household, 'dogs' | 'cats'> | null | undefined,
): string[] {
  if (!h) return [];
  const out: string[] = [];
  for (const c of cleaners) {
    if ((h.dogs ?? 0) > 0 && !c.ok_with_dogs) out.push(`${c.name} isn't comfortable with dogs, and this property has a dog.`);
    if ((h.cats ?? 0) > 0 && !c.ok_with_cats) out.push(`${c.name} isn't comfortable with cats, and this property has a cat.`);
  }
  return out;
}

const plural = (n: number, word: string) => `${n === 3 ? '3+' : n} ${word}${n === 1 ? '' : 's'}`;

/** One-line reminders for the cleaner, most important first. Empty when nothing is known. */
export function householdLines(h: Household): { icon: 'dog' | 'cat' | 'paw-print' | 'baby'; text: string; warn: boolean }[] {
  const lines: { icon: 'dog' | 'cat' | 'paw-print' | 'baby'; text: string; warn: boolean }[] = [];
  const pets = [
    h.dogs ? plural(h.dogs, 'dog') : null,
    h.cats ? plural(h.cats, 'cat') : null,
    h.other_pets,
  ].filter(Boolean);
  if (pets.length) {
    const during =
      h.pets_during === 'loose'
        ? 'loose in the house: keep outside doors closed'
        : h.pets_during === 'contained'
          ? "kept in a room or crate: don't open that door"
          : h.pets_during === 'outside'
            ? 'outside: keep the yard gate closed'
            : h.pets_during === 'away'
              ? 'away during the cleaning'
              : 'ask the client where they will be';
    lines.push({
      icon: h.dogs ? 'dog' : h.cats ? 'cat' : 'paw-print',
      text: `${pets.join(', ')}, ${during}.${h.pets_notes ? ` ${h.pets_notes}` : ''}`,
      warn: h.pets_during !== 'away',
    });
  }
  if (h.children_home === 'yes' || h.children_home === 'sometimes') {
    lines.push({
      icon: 'baby',
      text: `Children ${h.children_home === 'yes' ? 'usually' : 'may be'} home: keep products and tools out of reach, close gates and doors.${h.children_notes ? ` ${h.children_notes}` : ''}`,
      warn: true,
    });
  }
  return lines;
}

const styles = StyleSheet.create({
  gap: { gap: Spacing.two },
});
