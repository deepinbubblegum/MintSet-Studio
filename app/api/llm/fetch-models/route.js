import { NextResponse } from 'next/server';
import axios from 'axios';
import { findOwnModel } from '@/lib/services/model-access';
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

    let url = addressOf(endpoint);
    let key = String(apiKey ?? '').trim();
    if (!key && modelConfigId) {
      const saved = await findOwnModel({ userId: user.id, modelConfigId });
      // A stored key only goes to the address it was saved with
      if (addressOf(saved.endpoint) === url) key = saved.apiKey;
    }

    // Handle Ollama endpoint
    if (providerId === 'ollama') {
      // Remove possible /v1 or other version suffix
      url = url.replace(/\/v\d+$/, '');

      // Append /api if missing
      if (!url.includes('/api')) {
        url += '/api';
      }
      url += '/tags';
    } else {
      url += '/models';
    }

    const headers = {};
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }

    const response = await axios.get(url, { headers, timeout: 30000 });

    // Format response per provider
    let formattedModels = [];
    if (providerId === 'ollama') {
      // Ollama /api/tags format: { models: [{ name: 'model-name', ... }] }
      if (response.data.models && Array.isArray(response.data.models)) {
        formattedModels = response.data.models.map(item => ({
          modelId: item.name,
          modelName: item.name,
          providerId
        }));
      }
    } else {
      // Default handling (OpenAI-compatible)
      if (response.data.data && Array.isArray(response.data.data)) {
        formattedModels = response.data.data.map(item => ({
          modelId: item.id,
          modelName: item.id,
          providerId
        }));
      }
    }

    return NextResponse.json(formattedModels);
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
