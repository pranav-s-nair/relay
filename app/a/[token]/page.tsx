import { after } from 'next/server';
import { appContext } from '../../lib/context';
import { redeemActionToken } from '@jobs/actions';
import { kickOutbox } from '@jobs/kick';

export const dynamic = 'force-dynamic';

/**
 * The stateless action page (spec.md §5, §6 J2).
 *
 * This is the one place email "degrades" to, and the rule is absolute: it is a page that performs
 * the action and tells the partner what happened. It is not a login, it is not a portal, and an
 * expired link is answered with a fresh link rather than a sign-in prompt.
 */
export default async function ActionPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ctx = await appContext();
  const outcome = await redeemActionToken(ctx, token);
  after(() => kickOutbox(ctx));

  const { headline, body } = render(outcome);

  return (
    <div style={{ maxWidth: 520, margin: '72px auto', textAlign: 'center' }}>
      <h1 style={{ fontSize: 22, letterSpacing: '-0.02em', marginBottom: 10 }}>{headline}</h1>
      <p style={{ fontSize: 15, color: '#4a4f57', lineHeight: 1.55 }}>{body}</p>
      <p style={{ fontSize: 12, color: '#8b9099', marginTop: 32 }}>
        You can close this page. Nothing else is needed from you.
      </p>
    </div>
  );
}

function render(outcome: Awaited<ReturnType<typeof redeemActionToken>>): { headline: string; body: string } {
  switch (outcome.kind) {
    case 'ok':
      if (outcome.action === 'interested') {
        return {
          headline: 'Got it.',
          body: 'We have drafted the registration from the vendor’s own records and sent it to you to check. Nothing is submitted until you confirm it.',
        };
      }
      if (outcome.action === 'opt_out') {
        return {
          headline: 'Done — you will not hear from us again.',
          body: 'That is permanent and took effect immediately. No account, no settings page, no confirmation email.',
        };
      }
      return { headline: 'Thanks — noted.', body: 'We have recorded that and will adjust what we send you.' };
    case 'already_used':
      return {
        headline: 'You have already done this one.',
        body: 'These links work once, on purpose. If something looks wrong, reply to the original email and a person will pick it up.',
      };
    case 'expired':
      return {
        headline: 'That link had expired.',
        body: 'We have just emailed you a fresh one — it works for the next seven days. There is nothing to sign in to.',
      };
    case 'invalid':
    default:
      return {
        headline: 'That link is not valid.',
        body: 'Reply to the original email and a person will sort it out.',
      };
  }
}
