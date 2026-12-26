import { expect, test } from 'vitest';
import { inventory, removable, removeSave, summarize, type Saved } from './saves';
import { projectFile } from './files';
const text = JSON.stringify({
  name: 'Клетки',
  version: 1,
  savedAt: 1700000000000,
  mode: 'instance',
  frames: [
    { id: 'one', status: 'done', annotations: [{}, {}] },
    { id: 'two', status: 'inProgress', annotations: [{}] },
  ],
  classTemplate: { classes: [{}, {}] },
});
test('Сводка учитывает байты UTF-8, кадры, объекты и классы', () => {
  expect(summarize(text, 'Снимки')).toEqual({
    name: 'Снимки',
    valid: true,
    date: 1700000000000,
    bytes: new TextEncoder().encode(text).length,
    done: 1,
    frames: 2,
    objects: 3,
    classes: 2,
  });
});
test('Нераспознанный файл и копия только для чтения защищены от удаления', async () => {
  const info = summarize('повреждено', 'Папка');
  expect(info.valid).toBe(false);
  expect(removable({ ...info, active: false, kind: 'browser', key: 'a' })).toBe(true);
  const readonly: Saved = { ...summarize(text, 'Папка'), active: true, kind: 'readonly' };
  await expect(removeSave(readonly)).rejects.toThrow('недоступно');
});
test('Удаляется только проверенный файл разметки, изменение после просмотра блокирует удаление', async () => {
  let file = new File([text], projectFile, { lastModified: 1000 });
  const deleted: string[] = [];
  const handle = {
    async getFileHandle(name: string) {
      expect(name).toBe(projectFile);
      return { getFile: async () => file };
    },
    async removeEntry(name: string) {
      deleted.push(name);
    },
  } as FileSystemDirectoryHandle;
  const saved = (await inventory({ name: 'Снимки', files: new Map(), directory: handle }))
    .items[0]!;
  file = new File([text.replace('one', 'abc')], projectFile, { lastModified: 1000 });
  await expect(removeSave(saved)).rejects.toThrow('изменилось');
  expect(deleted).toEqual([]);
  expect(removable({ ...saved, valid: false })).toBe(false);
  file = new File([text], projectFile, { lastModified: 2000 });
  await expect(removeSave(saved)).rejects.toThrow('изменилось');
  expect(deleted).toEqual([]);
  await removeSave({ ...saved, date: 2000 });
  expect(deleted).toEqual([projectFile]);
});
