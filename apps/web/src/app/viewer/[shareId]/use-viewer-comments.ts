import type { CommentDto, ViewerPayloadDto, PreviewPayloadDto } from '@viewmark/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';

export function useViewerComments(payload: ViewerPayloadDto | PreviewPayloadDto) {
  const [comments, setComments] = useState(payload.comments);
  const revision = useRef(0);
  const {
    shareId,
    allowComments,
    modelVersion: { id },
  } = payload;

  const updateComments = useCallback((update: (previous: CommentDto[]) => CommentDto[]) => {
    revision.current += 1;
    setComments(update);
  }, []);

  useEffect(() => {
    if (shareId && !allowComments) return;
    let disposed = false;

    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      const startedAt = ++revision.current;
      try {
        const refreshed = shareId
          ? await api.listShareComments(shareId, id)
          : await api.listComments(id);
        if (!disposed && startedAt === revision.current) setComments(refreshed);
      } catch {
        // Keep visible threads and drafts during a transient failure.
      }
    };

    const interval = window.setInterval(refresh, 8_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [shareId, allowComments, id]);

  return [comments, updateComments] as const;
}
