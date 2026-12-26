import { appError } from '../core/model/errors';
import type { Frame, Project } from '../core/model/types';
import type { Reply } from '../workers/image';

declare global {
  interface Window {
    showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }
}

export type Source = {
  name: string;
  files: Map<string, File>;
  directory?: FileSystemDirectoryHandle;
  demo?: boolean;
};
export const projectFile = '.segmentation-project.json';

export async function folder(directory: FileSystemDirectoryHandle) {
  const files = new Map<string, File>();
  async function visit(handle: FileSystemDirectoryHandle, prefix: string) {
    for await (const [name, entry] of handle) {
      if (entry.kind === 'directory')
        await visit(await handle.getDirectoryHandle(name), prefix + name + '/');
      else if (isImage(name) || name === projectFile)
        files.set(prefix + name, await (await handle.getFileHandle(name)).getFile());
    }
  }
  await visit(directory, '');
  return { name: directory.name, files, directory };
}

function isImage(path: string) {
  return /\.(jpe?g|png|bmp|webp|tiff?)$/i.test(path);
}

function addFile(files: Map<string, File>, path: string, file: File) {
  if (files.has(path))
    throw appError(
      'storage',
      'Повторяется путь: ' + path + '. Откройте общую папку с исходниками.',
    );
  files.set(path, file);
}
export function selected(list: File[]) {
  const files = new Map<string, File>();
  const root = list[0]?.webkitRelativePath.split('/')[0];
  for (const file of list)
    addFile(files, file.webkitRelativePath.slice((root?.length ?? 0) + 1) || file.name, file);
  return { name: root || 'Файлы', files };
}

export async function dropped(data: DataTransfer): Promise<Source> {
  const fallback = Array.from(data.files);
  const entries = Array.from(data.items, (item) => item.webkitGetAsEntry()).filter(
    (entry) => entry !== null,
  );
  if (!entries.length) return selected(fallback);
  const files = new Map<string, File>();
  async function visit(entry: FileSystemEntry, prefix: string) {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      addFile(files, prefix + file.name, file);
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    while (true) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (!batch.length) return;
      for (const child of batch) await visit(child, prefix + entry.name + '/');
    }
  }
  for (const entry of entries) await visit(entry, '');
  if (entries.length === 1 && entries[0]!.isDirectory) {
    const name = entries[0]!.name;
    return {
      name,
      files: new Map(Array.from(files, ([path, file]) => [path.slice(name.length + 1), file])),
    };
  }
  return { name: 'Файлы', files };
}

// Смещения относятся к конкретному File и не попадают в проект.
export const tiffOffsets = new WeakMap<File, number[]>();
export async function scan(source: Source) {
  const frames: Frame[] = [];
  const errors: string[] = [];
  let decoder: Worker | undefined;
  const collator = new Intl.Collator('ru', { numeric: true });
  try {
    for (const path of [...source.files.keys()].sort(collator.compare)) {
      if (!isImage(path)) continue;
      const file = source.files.get(path)!;
      const frame: Frame = {
        id: path,
        fileName: path,
        width: 0,
        height: 0,
        status: 'unannotated',
        annotations: [],
      };
      if (!/\.tiff?$/i.test(path)) {
        frames.push(frame);
        continue;
      }
      const worker = (decoder ??= new Worker(new URL('../workers/image.ts', import.meta.url), {
        type: 'module',
      }));
      const reply = await new Promise<Reply>((resolve, reject) => {
        worker.onmessage = (event) => resolve(event.data);
        worker.onerror = worker.onmessageerror = () =>
          reject(appError('storage', 'Не запустился обработчик TIFF.'));
        worker.postMessage({ kind: 'pages', file, withOffsets: true });
      });
      if (reply.kind !== 'pages') {
        errors.push(path);
        continue;
      }
      if (reply.directories) tiffOffsets.set(file, reply.directories);
      reply.pages.forEach((size, pageIndex) =>
        frames.push({ ...frame, ...size, id: path + '#' + pageIndex, pageIndex, annotations: [] }),
      );
    }
  } finally {
    decoder?.terminate();
  }
  if (!frames.length)
    throw appError('storage', 'Не найдены доступные изображения JPEG, PNG, BMP, WebP или TIFF.');
  return { frames, errors };
}

export async function demo() {
  const canvas = document.createElement('canvas');
  canvas.width = 1440;
  canvas.height = 960;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#102933';
  context.fillRect(0, 0, 1440, 960);
  const outer = [];
  for (let i = 0; i < 34; i++) {
    const x = i === 0 ? 720 : (i * 461) % 1440,
      y = i === 0 ? 480 : (i * 173) % 960;
    const radius = i === 0 ? 158 : 38 + ((i * 53) % 65);
    if (i && Math.hypot(x - 720, y - 480) < radius + 165) continue;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, '#1e5960');
    gradient.addColorStop(0.7, '#226575');
    gradient.addColorStop(0.96, '#6bcabb');
    gradient.addColorStop(1, '#153e49');
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#113d54';
    context.beginPath();
    context.arc(x - radius * 0.2, y, radius * 0.37, 0, Math.PI * 2);
    context.fill();
  }
  for (let i = 0; i < 64; i++)
    outer.push({
      x: 720 + 158 * Math.cos((i * Math.PI) / 32),
      y: 480 + 158 * Math.sin((i * Math.PI) / 32),
    });
  const file = new File(
    [
      await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((blob) =>
          blob ? resolve(blob) : reject(appError('storage', 'Не удалось создать демо.')),
        ),
      ),
    ],
    'Клетки.png',
    { type: 'image/png' },
  );
  const source = { ...selected([file]), demo: true, name: 'Демо-пример' };
  const project: Project = {
    name: source.name,
    mode: 'instance',
    classTemplate: {
      classes: [{ id: 1, name: 'Клетка', color: '#ffbc55', hotkey: '1', attributes: [] }],
    },
    frames: [
      {
        id: file.name,
        fileName: file.name,
        width: 1440,
        height: 960,
        status: 'inProgress',
        annotations: [
          {
            id: '1',
            classId: 1,
            zOrder: 0,
            visible: true,
            locked: false,
            occluded: false,
            crowd: false,
            attributes: {},
            polygons: [{ outer, holes: [] }],
          },
        ],
      },
    ],
  };
  return { source, project };
}
