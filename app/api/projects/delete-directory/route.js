import { getProjectPath } from '@/lib/db/base';
import { isProjectFolder } from '@/lib/db/projects';
import { NextResponse } from 'next/server';
import fs from 'fs';
import { promisify } from 'util';
import { withAuth } from '@/lib/auth/guard';

const rmdir = promisify(fs.rm);

/**
 * Delete project directory
 * @returns {Promise<Response>} Operation result response
 */
export const POST = withAuth({ scope: 'admin' }, async request => {
  try {
    const { projectId } = await request.json();

    if (!projectId) {
      return NextResponse.json(
        {
          success: false,
          error: 'Project ID is required'
        },
        { status: 400 }
      );
    }

    const projectPath = await getProjectPath(projectId);

    // Check if directory exists
    if (!fs.existsSync(projectPath)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Project directory not found'
        },
        { status: 404 }
      );
    }

    // This is for folders that were never migrated
    if (await isProjectFolder(projectId)) {
      return NextResponse.json({ success: false, error: 'The folder belongs to a project' }, { status: 409 });
    }

    // Recursively remove directory
    await rmdir(projectPath, { recursive: true, force: true });

    return NextResponse.json({
      success: true,
      message: 'Project directory deleted'
    });
  } catch (error) {
    console.error('Failed to delete project directory:', String(error));
    return NextResponse.json(
      {
        success: false,
        error: error.message
      },
      { status: 500 }
    );
  }
});
