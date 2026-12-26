import { NextResponse } from 'next/server';
import { getLlmProviders } from '@/lib/db/llm-providers';
import { sortProvidersByPriority } from '@/lib/util/providerLogo';
import { withAuth } from '@/lib/auth/guard';

// Get LLM provider data
export const GET = withAuth({ scope: 'user' }, async () => {
  try {
    const result = await getLlmProviders();
    return NextResponse.json(sortProvidersByPriority(result, item => item.id));
  } catch (error) {
    console.error('Database query error:', String(error));
    return NextResponse.json({ error: 'Database query failed' }, { status: 500 });
  }
});
