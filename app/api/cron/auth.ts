import { NextResponse } from 'next/server';

/**
 * These are public HTTPS endpoints. Anyone who guesses the path can otherwise run our jobs.
 * Vercel Cron sends `Authorization: Bearer $CRON_SECRET`.
 */
export function authorizeCron(request: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) return null; // local development
  const header = request.headers.get('authorization');
  if (header === `Bearer ${secret}`) return null;
  return new NextResponse('unauthorized', { status: 401 });
}
