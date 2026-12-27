import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';
import { getProjectPath } from '@/lib/db/base';
import { withAuth } from '@/lib/auth/guard';
import { getDatasets } from '@/lib/db/datasets';
import { answerPairs, formatDataBatch } from '@/lib/util/datasetFormat';

export const POST = withAuth({ scope: 'project' }, async (request, { projectId }) => {
  try {
    const { systemPrompt, status, confirmedOnly, includeCOT, reasoningLanguage } = await request.json();

    const projectPath = await getProjectPath(projectId);
    const configPath = path.join(projectPath, 'dataset_info.json');
    const alpacaPath = path.join(projectPath, 'alpaca.json');
    const sharegptPath = path.join(projectPath, 'sharegpt.json');
    const dpoPath = path.join(projectPath, 'dpo.json');
    const multilingualThinkingPath = path.join(projectPath, 'multilingual-thinking.json');

    // 获取数据集. A page from before the update sends confirmedOnly
    const wanted = status ?? (confirmedOnly ? 'confirmed' : 'all');
    const datasets = await getDatasets(projectId, wanted);
    const pairs = answerPairs(await getDatasets(projectId, wanted, true), { includeCOT });

    // 创建 dataset_info.json 配置
    const config = {
      [`[Easy Dataset] [${projectId}] Alpaca`]: {
        file_name: 'alpaca.json',
        columns: {
          prompt: 'instruction',
          query: 'input',
          response: 'output',
          system: 'system'
        }
      },
      [`[Easy Dataset] [${projectId}] ShareGPT`]: {
        file_name: 'sharegpt.json',
        formatting: 'sharegpt',
        columns: {
          messages: 'messages'
        },
        tags: {
          role_tag: 'role',
          content_tag: 'content',
          user_tag: 'user',
          assistant_tag: 'assistant',
          system_tag: 'system'
        }
      },
      [`[Easy Dataset] [${projectId}] multilingual-thinking`]: {
        file_name: 'multilingual-thinking.json',
        formatting: 'multilingual-thinking',
        columns: {
          messages: 'messages'
        },
        tags: {
          role_tag: 'role',
          content_tag: 'content',
          user_tag: 'user',
          assistant_tag: 'assistant',
          system_tag: 'system'
        }
      }
    };

    // An entry without data could not be loaded
    if (pairs.length > 0) {
      config[`[Easy Dataset] [${projectId}] DPO`] = {
        file_name: 'dpo.json',
        ranking: true,
        columns: {
          prompt: 'instruction',
          query: 'input',
          chosen: 'chosen',
          rejected: 'rejected',
          system: 'system'
        }
      };
      const rows = pairs.map(({ question, chosen, rejected }) => ({
        instruction: question,
        input: '',
        chosen,
        rejected,
        system: systemPrompt || ''
      }));
      await fs.promises.writeFile(dpoPath, JSON.stringify(rows, null, 2));
    }

    // 生成数据文件
    const inFormat = formatType =>
      JSON.stringify(
        formatDataBatch(datasets, {
          formatType,
          systemPrompt,
          includeCOT,
          reasoningLanguage,
          alpacaFieldType: 'instruction'
        }),
        null,
        2
      );

    await fs.promises.writeFile(multilingualThinkingPath, inFormat('multilingualthinking'));

    // 写入文件
    await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2));
    // Only after the config no longer names it
    if (pairs.length === 0) await fs.promises.rm(dpoPath, { force: true });
    await fs.promises.writeFile(alpacaPath, inFormat('alpaca'));
    await fs.promises.writeFile(sharegptPath, inFormat('sharegpt'));

    return NextResponse.json({
      success: true,
      configPath,
      files: [
        { path: alpacaPath, format: 'alpaca' },
        { path: sharegptPath, format: 'sharegpt' },
        { path: multilingualThinkingPath, format: 'multilingual-thinking' },
        ...(pairs.length > 0 ? [{ path: dpoPath, format: 'dpo' }] : [])
      ]
    });
  } catch (error) {
    console.error('Error generating Llama Factory config:', String(error));
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
});
