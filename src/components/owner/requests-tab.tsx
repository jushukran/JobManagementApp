import { RequestList, type RequestRow } from '@/components/booking/request-list';
import { ErrorText, Heading, Loading, Screen } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { must, useLoad } from '@/lib/use-load';

export function RequestsTab() {
  const { data, error, loading, reload } = useLoad(
    async () =>
      must(
        await supabase
          .from('booking_requests')
          .select('*, property:properties(label, address), client:clients(name)')
          .order('created_at', { ascending: false })
          .limit(200),
      ) as RequestRow[],
    [],
  );

  const open = data?.filter((r) => r.status === 'new') ?? [];
  const quoted = data?.filter((r) => r.status === 'quoted') ?? [];
  const done = data?.filter((r) => r.status !== 'new' && r.status !== 'quoted') ?? [];

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && (
        <>
          <Heading>New ({open.length})</Heading>
          <RequestList requests={open} mode="owner" emptyText="No new requests." />
          {quoted.length > 0 && (
            <>
              <Heading>Quoted, not yet booked ({quoted.length})</Heading>
              <RequestList requests={quoted} mode="owner" emptyText="" />
            </>
          )}
          <Heading>Answered</Heading>
          <RequestList requests={done} mode="owner" emptyText="Nothing answered yet." />
        </>
      )}
    </Screen>
  );
}
