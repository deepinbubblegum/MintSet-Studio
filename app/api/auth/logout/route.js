import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth/guard';
import { deleteSession, sessionCookie } from '@/lib/auth/session';

export const POST = withAuth({ scope: 'user' }, async request => {
  await deleteSession(request);
  return NextResponse.json({ success: true }, { headers: { 'set-cookie': sessionCookie(request, null) } });
});
