import { NextResponse } from 'next/server';
import { findUnmigrated } from '@/lib/db/fileToDb';
import { withAuth } from '@/lib/auth/guard';

/**
 * Get list of unmigrated projects
 * @returns {Promise<Response>} Response containing unmigrated project IDs
 */
export const GET = withAuth({ scope: 'admin' }, async () => {
  try {
    return NextResponse.json({ success: true, data: await findUnmigrated() });
  } catch (error) {
    console.error('Failed to get unmigrated project list:', String(error));
    return NextResponse.json(
      {
        success: false,
        error: error.message
      },
      { status: 500 }
    );
  }
});
