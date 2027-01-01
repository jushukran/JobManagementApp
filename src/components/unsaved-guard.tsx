import { usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Guard = {
  /** Runs `go` (a navigation) without asking. Does nothing if the form was closed while the save was running. */
  leave: (go: () => void) => void;
  /** What is on screen now is saved: only later changes count. */
  saved: () => void;
  /** Render this anywhere in the form. */
  prompt: ReactNode;
};

/**
 * Asks before a form with unsaved changes is closed (Back, swipe, the browser's Back or reload). `values` is everything
 * the user can change; `ready` turns true once a form that loads its values has them. Navigate through `leave` after a save.
 */
export function useUnsavedGuard(values: readonly unknown[], ready = true): Guard {
  const theme = useTheme();
  const now = JSON.stringify(values);
  const [opened, setOpened] = useState<string | null>(ready ? now : null);
  const [done, setDone] = useState(false);
  /** Set while asking: carries on with whatever was closing the form. */
  const [closing, setClosing] = useState<{ carryOn: () => void } | null>(null);
  if (ready && opened === null) setOpened(now);

  const unsaved = !done && opened !== null && now !== opened;
  const allowClose = usePreventRemove(unsaved, ({ repeat }) => setClosing({ carryOn: repeat }));

  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const leave = useCallback(
    (go: () => void) => {
      if (!open.current) return;
      setDone(true);
      setClosing(null);
      allowClose();
      go();
    },
    [allowClose],
  );
  const saved = useCallback(() => {
    setClosing(null);
    setOpened(null);
  }, []);

  const keep = () => setClosing(null);
  const prompt = (
    <Modal transparent visible={closing !== null && unsaved} animationType="fade" onRequestClose={keep}>
      <View style={[styles.overlay, { backgroundColor: `rgba(${theme.shade}, 0.35)` }]}>
        <View
          role="alertdialog"
          aria-modal
          aria-label="Close without saving?"
          style={[styles.box, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <ThemedText type="smallBold">Close without saving?</ThemedText>
          <ThemedText type="small">What you entered here will be lost.</ThemedText>
          <Button title="Keep editing" onPress={keep} />
          <Button
            title="Discard"
            variant="secondary"
            onPress={() => {
              setDone(true);
              setClosing(null);
              closing?.carryOn();
            }}
          />
        </View>
      </View>
    </Modal>
  );
  return { leave, saved, prompt };
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: Spacing.three },
  box: { width: '100%', maxWidth: 360, borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: Spacing.three, gap: 12 },
});
