import { getProjectPath } from '@/lib/db/base';
import { NextResponse } from 'next/server';
import fs from 'fs';
import { promisify } from 'util';

const rmdir = promisify(fs.rm);

/**
 * Delete project directory
 * @returns {Promise<Response>} Operation result response
 */
export async function POST(request) {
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
}
