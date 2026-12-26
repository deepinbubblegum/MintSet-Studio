import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';
import { getProjectPath } from '@/lib/db/base';
import { withAuth } from '@/lib/auth/guard';

export const GET = withAuth({ scope: 'project' }, async (request, { projectId }) => {
  try {
    const configPath = path.join(await getProjectPath(projectId), 'dataset_info.json');

    const exists = fs.existsSync(configPath);

    return NextResponse.json({
      exists,
      configPath: exists ? configPath : null
    });
  } catch (error) {
    console.error('Error checking Llama Factory config:', String(error));
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
});
