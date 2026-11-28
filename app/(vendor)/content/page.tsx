import { appContext, DEMO_TENANT } from '../../lib/context';
import { contentLibrary } from '@adapters/store/views';
import { Card, Empty, Table } from '../../ui';

export const dynamic = 'force-dynamic';

/** spec.md §11.4 — approved assets, and the gap log that J6 fills when it cannot answer. */
export default async function ContentPage() {
  const ctx = await appContext();
  const { assets, gaps } = await contentLibrary(ctx.db, DEMO_TENANT);

  return (
    <>
      <h1 style={{ fontSize: 20, margin: '0 0 18px', letterSpacing: '-0.02em' }}>Content</h1>

      <Card
        title={`Content gaps (${gaps.length})`}
        hint="Questions partners asked that the approved corpus could not answer. Relay logged them instead of guessing."
      >
        {gaps.length === 0 ? <Empty>No open gaps.</Empty> : (
          <Table
            head={['Partner', 'Question', 'Asked']}
            rows={gaps.map((row) => [row.partnerName, row.gap.question, row.gap.askedAt.toDateString()])}
          />
        )}
      </Card>

      <Card title={`Approved library (${assets.filter((a) => a.approved).length})`} hint="The only corpus partner-facing answers may draw on.">
        <Table
          head={['Title', 'Topics', 'Approved', 'Version']}
          rows={assets.map((asset) => [
            asset.title,
            (asset.topics as string[]).join(', '),
            asset.approved ? 'yes' : 'no',
            asset.version,
          ])}
        />
      </Card>
    </>
  );
}
