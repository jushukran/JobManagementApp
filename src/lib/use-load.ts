import { useFocusEffect } from 'expo-router';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

type LoadResult<T> = { data: T | null; error: string | null; loading: boolean; reload: () => Promise<void> };

/**
 * Runs `fn` whenever the screen gains focus (so lists refresh after editing on a pushed screen)
 * and again whenever a value in `deps` changes. `fn` should throw on failure; the message is
 * surfaced to the screen and logged. `deps` must be JSON-serialisable.
 */
export function useLoad<T>(fn: () => Promise<T>, deps: readonly unknown[]): LoadResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Always call the latest fn without making `reload` change identity on every render,
  // which would re-fire the focus effect in a loop.
  const fnRef = useRef(fn);
  useLayoutEffect(() => {
    fnRef.current = fn;
  });

  const depsKey = JSON.stringify(deps);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fnRef.current());
      setError(null);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error('[load] failed', depsKey, e);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [depsKey]);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  return { data, error, loading, reload };
}

/** Unwraps a Supabase `{ data, error }` result, throwing so useLoad / callers see the message. */
export function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}
