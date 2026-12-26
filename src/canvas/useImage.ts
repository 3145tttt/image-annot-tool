import { useSession } from '../store/session';
import { tiffOffsets } from '../storage/files';
import { useEffect, useRef, useState } from 'react';
import { connect, releaseGrab } from '../store/segmentation';
import type { Tool } from '../store/editor';
import type { Reply } from '../workers/image';
import type { Stretch } from '../core/model/stretch';
import { appError } from '../core/model/errors';
export function useImage(
  file: File,
  page: number | undefined,
  tool: Tool,
  gamma: number,
  stretch: Stretch,
  onSize: (width: number, height: number, depth: number) => void,
) {
  const worker = useRef<Worker | null>(null);
  const [image, setImage] = useState<ImageBitmap>();
  const [error, setError] = useState('');

  const notify = useRef(onSize);
  notify.current = onSize;
  const ready = !!image;
  useEffect(() => {
    const decoder = new Worker(new URL('../workers/image.ts', import.meta.url), { type: 'module' });
    worker.current = decoder;
    let current: ImageBitmap | undefined;
    const { session, index } = useSession.getState();
    let unsubscribe: (() => void) | undefined;
    decoder.onerror = decoder.onmessageerror = () => {
      unsubscribe?.();
      worker.current = null;
      decoder.terminate();
      current?.close();
      current = undefined;
      setImage(undefined);
      setError('Ошибка просмотра. Откройте кадр заново.');
    };
    decoder.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.kind === 'error') {
        setError(data.message);
        return;
      }
      if (data.kind !== 'image') return;
      if (!current) {
        const { width, height } = data.bitmap;
        const depth = data.depth;
        function reportSize() {
          const state = useSession.getState();
          if (state.busy) return;
          unsubscribe?.();
          if (state.session === session && state.index === index)
            notify.current(width, height, depth);
        }
        // При отмене открытия папки декодер не отправит размеры повторно.
        if (useSession.getState().busy) unsubscribe = useSession.subscribe(reportSize);
        else reportSize();
      }
      current?.close();
      current = data.bitmap;
      setImage(current);
    };
    decoder.postMessage({
      kind: 'open',
      file,
      page,
      directory: page === undefined ? undefined : tiffOffsets.get(file)?.[page],
    });
    return () => {
      unsubscribe?.();
      decoder.terminate();
      current?.close();
    };
  }, [file, page]);
  const initial = useRef(true);
  useEffect(() => {
    if (!ready) return;
    if (initial.current && gamma === 1 && stretch.mode === 'auto') {
      initial.current = false;
      return;
    }
    initial.current = false;
    const timer = setTimeout(
      () => worker.current?.postMessage({ kind: 'render', gamma, stretch }),
      120,
    );
    return () => clearTimeout(timer);
  }, [ready, gamma, stretch]);
  const width = image?.width ?? 0,
    height = image?.height ?? 0;
  useEffect(() => {
    const decoder = worker.current;
    if (!ready || !decoder || !width || !height || (tool !== 'G' && tool !== 'W')) return;
    const pending = new Set<() => void>();
    function failReads() {
      for (const cancel of pending) cancel();
    }
    decoder.addEventListener('error', failReads);
    decoder.addEventListener('messageerror', failReads);
    const read = <T>(job: object) => {
      if (worker.current !== decoder)
        return Promise.reject(appError('editor', 'Откройте кадр заново.'));
      return new Promise<T>((resolve, reject) => {
        const { port1, port2 } = new MessageChannel();
        function cancel() {
          pending.delete(cancel);
          port1.close();
          reject(appError('editor', 'Чтение отменено.'));
        }
        pending.add(cancel);
        port1.onmessage = ({ data }: MessageEvent<T | null>) => {
          port1.close();
          pending.delete(cancel);
          if (data) resolve(data);
          else reject(appError('editor', 'Не удалось прочитать пиксели.'));
        };
        port1.onmessageerror = cancel;
        try {
          decoder.postMessage({ ...job, port: port2 }, [port2]);
        } catch {
          port2.close();
          cancel();
        }
      });
    };
    const disconnect = connect(tool, {
      width,
      height,
      flood: (seed) => read({ kind: 'flood', seed }),
      readRgba: (x, y, width, height, cols = width, rows = height) =>
        read({ kind: 'tile', x, y, width, height, cols, rows }),
    });
    return () => {
      decoder.removeEventListener('error', failReads);
      decoder.removeEventListener('messageerror', failReads);
      disconnect();
      for (const cancel of pending) cancel();
    };
  }, [ready, tool, width, height, file, page]);
  useEffect(() => releaseGrab, []);
  return { image, ready, error, width, height };
}
