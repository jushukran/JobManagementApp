import { useFocusEffect } from 'expo-router';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

type LoadResult<T> = { data: T | null; error: string | null; loading: boolean; reload: () => Promise<void> };

/**
 * Runs `fn` whenever the screen gains focus (so lists refresh after editing on a pushed screen)
 * and again whenever a value in `deps` changes. `fn` should throw on failure; the message is
 * surfaced to the screen and logged. Only the latest run counts: a slow earlier answer never
 * replaces it. `deps` must be JSON-serialisable.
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

  const runRef = useRef(0);
  const depsKey = JSON.stringify(deps);
  const reload = useCallback(async () => {
    const run = ++runRef.current;
    setLoading(true);
    try {
      const next = await fnRef.current();
      if (run !== runRef.current) return;
      setData(next);
      setError(null);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error('[load] failed', depsKey, e);
      if (run === runRef.current) setError(message);
    } finally {
      if (run === runRef.current) setLoading(false);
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
