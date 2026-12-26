'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import axios from 'axios';
import { useSetAtom } from 'jotai';
import { watchSession } from '@/lib/auth/client';
import { toast } from 'sonner';
import { MODEL_NOT_READY } from '@/constant/model';
import i18n from '@/lib/i18n';
// Loading it also removes stored API keys, on every page
import { modelConfigListAtom, selectedModelInfoAtom } from '@/lib/store';

/** Tells what to do, because some screens only say that something failed */
function explain(error) {
  if (error !== MODEL_NOT_READY) return undefined;
  const text = i18n.t('models.notReady');
  // The id leaves one message when a hundred requests are refused
  toast.error(text, { id: 'model-not-ready', duration: 6000 });
  return text;
}

/** Must come before everything that sends requests, because effects run in that order. */
export default function SessionGuard() {
  const router = useRouter();
  const setModels = useSetAtom(modelConfigListAtom);
  const setSelectedModel = useSetAtom(selectedModelInfoAtom);

  useEffect(() => {
    const leaveProject = () => {
      router.replace('/');
      setModels([]);
      setSelectedModel(null);
      // The page has often reported the same refusal as some failure of its own
      toast.dismiss();
      toast.error(i18n.t('auth.projectGone'), { id: 'project-gone', duration: 8000 });
    };
    return watchSession(window, axios, explain, leaveProject);
  }, [router, setModels, setSelectedModel]);
  return null;
}
