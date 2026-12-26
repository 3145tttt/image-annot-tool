// Классический Worker нужен для importScripts в сборках OpenCV.js с UMD.
self.onmessage = async ({ data }) => {
  try {
    if (data.opencv) {
      self.postMessage({ ratio: 0.15, status: 'Загрузка OpenCV.js…' });
      self.Module = { locateFile: (name) => new URL(name, data.opencv).href };
      importScripts(data.opencv);
    }
    await import(data.entry);
    self.onmessage({ data: { kind: 'init', grab: !!data.opencv } });
  } catch {
    self.postMessage({
      error: data.opencv
        ? 'Не удалось загрузить локальную сборку OpenCV.js. Проверьте файлы приложения.'
        : 'Не удалось запустить волшебную палочку.',
    });
  }
};
