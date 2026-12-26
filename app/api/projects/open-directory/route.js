import { getProjectPath } from '@/lib/db/base';
import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import { withAuth } from '@/lib/auth/guard';

/**
 * Open project directory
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
    const opener = { win32: 'explorer', darwin: 'open' }[process.platform] || 'xdg-open';

    // No shell, so the path can never be read as a command. Only wait for the start: explorer exits with 1 on success.
    await new Promise((resolve, reject) => {
      const child = spawn(opener, [projectPath], { stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', resolve);
    });

    return NextResponse.json({
      success: true,
      message: 'Project directory opened'
    });
  } catch (error) {
    console.error('Failed to open project directory:', String(error));
    return NextResponse.json(
      {
        success: false,
        error: error.message
      },
      { status: 500 }
    );
  }
});
