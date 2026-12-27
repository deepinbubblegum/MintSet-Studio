import { NextResponse } from 'next/server';
import { findOwnModel } from '@/lib/services/model-access';
import { fetchModelList } from '@/lib/services/model-list';
import { normalizeEndpoint } from '@/lib/util/model';
import { HttpError, withAuth } from '@/lib/auth/guard';

const addressOf = endpoint => normalizeEndpoint(endpoint).replace(/\/+$/, '');

// Fetch model list from provider, with a typed key or the stored one of a saved model
export const POST = withAuth({ scope: 'user' }, async (request, { user }) => {
  try {
    const { endpoint, providerId, apiKey, modelConfigId } = await request.json();

    if (!endpoint) {
      return NextResponse.json({ error: 'Missing required parameter: endpoint' }, { status: 400 });
    }

    const url = addressOf(endpoint);
    let key = String(apiKey ?? '').trim();
    if (!key && modelConfigId) {
      const saved = await findOwnModel({ userId: user.id, modelConfigId });
      // A stored key only goes to the address it was saved with
      if (addressOf(saved.endpoint) === url) key = saved.apiKey;
    }

    const models = await fetchModelList({ endpoint: url, providerId, apiKey: key });
    return NextResponse.json(models.map(({ id }) => ({ modelId: id, modelName: id, providerId })));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Failed to fetch model list:', String(error));

    // Handle known error shapes
    if (error.response) {
      if (error.response.status === 401) {
        // Not 401, which means that the session ended
        return NextResponse.json({ error: 'Invalid API key' }, { status: 403 });
      }
      return NextResponse.json(
        { error: `Failed to fetch model list: ${error.response.statusText}` },
        { status: error.response.status }
      );
    }

    return NextResponse.json({ error: `Failed to fetch model list: ${error.message}` }, { status: 500 });
  }
});
