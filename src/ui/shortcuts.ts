import { useSession } from '../store/session';
export function allowShortcut(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    useSession.getState().busy ||
    document.querySelector('dialog[open]')
  )
    return false;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return true;
  if (target.closest('input,textarea,select,[contenteditable=true]')) return false;
  return !target.closest('button,a') || !['Enter', 'Space'].includes(event.code);
}
