export type ErrorKind = 'geometry' | 'format' | 'storage' | 'image' | 'segmentation' | 'editor';

// Только ошибки приложения содержат текст, подготовленный для пользователя.
export function appError(kind: ErrorKind, message: string) {
  return Object.assign(Error(message), { kind });
}

export function isAppError(value: unknown): value is Error & { kind: ErrorKind } {
  return (
    value instanceof Error &&
    'kind' in value &&
    ['geometry', 'format', 'storage', 'image', 'segmentation', 'editor'].includes(
      String(value.kind),
    )
  );
}
