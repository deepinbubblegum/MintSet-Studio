import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth/guard';

export const GET = withAuth({ scope: 'user' }, (request, { user }) => NextResponse.json(user));
