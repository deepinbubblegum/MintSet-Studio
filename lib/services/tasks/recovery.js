/**
 * 任务恢复服务
 * 用于在服务启动时检查并恢复未完成的任务
 */
import { db as prisma } from '@/lib/db/index';
import { abortTasks } from '@/lib/services/task-context';
import { processTask, updateTask } from './index';

/**
 * 恢复未完成的任务
 * 在应用启动时自动执行一次
 */
export async function recoverPendingTasks() {
  // 如果已经初始化过，直接返回。next build loads this file too, and must not touch the tasks of the real database
  if (process.env.INITED || process.env.NEXT_PHASE === 'phase-production-build') {
    return;
  }

  process.env.INITED = true;

  try {
    console.log('Checking unfinished tasks...');

    // 查找所有处理中的任务
    const pendingTasks = await prisma.task.findMany({
      where: {
        status: 0, // 处理中的任务
        // This can run long after the start: a task of this run is not left over.
        // The clock at the start, as uptime() can leave out the time that a computer sleeps
        createAt: { lt: new Date(performance.timeOrigin) }
      }
    });

    if (pendingTasks.length === 0) {
      console.log('No tasks to recover');
      return;
    }

    console.log(`Found ${pendingTasks.length} unfinished tasks, recovering...`);

    // 遍历处理每个任务
    for (const task of pendingTasks) {
      try {
        // 根据任务类型调用对应的处理函数
        switch (task.taskType) {
          case 'question-generation':
          case 'answer-generation':
          case 'autopilot':
            // 异步处理，不等待完成
            processTask(task.id).catch(error => {
              console.error(`Failed to recover task ${task.id}:`, String(error));
            });
            break;
          default:
            console.warn(`Other Task: ${task.taskType}`);
            await updateTask(task.id, {
              status: 2,
              note: 'Processing failed: the app was restarted before this task ended'
            });
            // Somebody can have gone on with a blind test since the start
            abortTasks([task.id]);
        }
      } catch (error) {
        console.error(`Failed to recover task ${task.id}:`, error);
      }
    }

    console.log('Task recovery started; unfinished tasks will continue in the background');
  } catch (error) {
    console.error('Task recovery error:', error);
  }
}

// 在模块加载时自动执行恢复
recoverPendingTasks().catch(error => {
  console.error('Failed to run task recovery:', error);
});
