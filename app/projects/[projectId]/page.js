'use client';

import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';

export default function ProjectPage() {
  const router = useRouter();
  const { projectId } = useParams();

  // 默认重定向到文本分割页面
  useEffect(() => {
    router.push(`/projects/${projectId}/text-split`);
  }, [projectId, router]);

  return null;
}
