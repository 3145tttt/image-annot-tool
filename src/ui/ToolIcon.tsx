import type { Tool } from '../store/editor';

const paths = {
  V: 'M4 3l16 9-7 1-3 8z M13 13l6 7',
  N: 'M6 6l12 2 M19 10l-3 8 M14 19l-10-4 M4 13l1-6 M3 3h4v4H3z M17 6h4v4h-4z M14 17h4v4h-4z M2 13h4v4H2z',
  B: 'M8 14C4 13 5 19 2 20c4 2 9 0 9-3q0-2-3-3Z M8 14L18 3a2 2 0 0 1 3 3L11 17',
  E: 'M7 20l-4-4a2 2 0 0 1 0-3L13 3a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3l-9 9H7Z M7 9l8 8 M12 20h9',
  W: 'M3 18L15 6l3 3L6 21z M12 9l3 3 M6 2v6 M3 5h6 M19 14v6 M16 17h6 M20 2v3 M18.5 3.5h3',
  G: 'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M7 13c0-3 2-7 5-6s6 4 5 7-5 4-8 2q-2-1-2-3Z',
  H: 'M7 13V6a1.6 1.6 0 0 1 3.2 0v5-7.5a1.6 1.6 0 0 1 3.2 0V11 5a1.6 1.6 0 0 1 3.2 0v7-4a1.6 1.6 0 0 1 3.2 0v7a7 7 0 0 1-7 7c-3 0-5-1-7-4l-3-5c-1-2 1-3 2-2Z',
  cut: 'M4 3l17 4-3 14-15-3Z M9 8l7 3-5 5Z',
  cross: 'M12 5a7 7 0 1 0 0 14 7 7 0 1 0 0-14 M12 2v6 M12 16v6 M2 12h6 M16 12h6',
};

export function ToolIcon({ tool }: { tool: Tool | 'cross' }) {
  return (
    <>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={paths[tool]} />
      </svg>
      {tool !== 'cut' && tool !== 'cross' && <kbd aria-hidden="true">{tool}</kbd>}
    </>
  );
}
