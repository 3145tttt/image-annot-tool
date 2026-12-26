import { diagnostic, t } from '../language';
import { useImage } from './useImage';
import { allowShortcut } from '../ui/shortcuts';
import { ToolHint } from './ToolHint';

import { useEffect, useRef, useState } from 'react';
import { useDrawing, render } from './edit';
import { useEditor } from '../store/editor';
import type { Project, Frame } from '../core/model/types';
import type { Stretch } from '../core/model/stretch';

type View = { x: number; y: number; scale: number };
type Props = {
  file: File;
  frame: Frame;
  hand: boolean;
  cross: boolean;
  gamma: number;
  filter: string;
  stretch: Stretch;
  onSize: (width: number, height: number, depth: number) => void;
  project: Project;
};
function prepareLayer(
  canvas: HTMLCanvasElement,
  size: { width: number; height: number },
  view: View,
) {
  const ratio = devicePixelRatio;

  const pixelWidth = Math.round(size.width * ratio),
    pixelHeight = Math.round(size.height * ratio);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const context = canvas.getContext('2d')!;
  context.resetTransform();
  context.clearRect(0, 0, pixelWidth, pixelHeight);
  context.imageSmoothingEnabled = false;
  context.scale(ratio, ratio);
  context.translate(view.x, view.y);
  context.scale(view.scale, view.scale);
  return context;
}
export function Viewer({
  file,
  frame,
  hand,
  cross,
  gamma,
  filter,
  stretch,
  onSize,
  project,
}: Props) {
  const surface = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null),
    fills = useRef<HTMLCanvasElement>(null),
    contours = useRef<HTMLCanvasElement>(null),
    overlay = useRef<HTMLCanvasElement>(null);
  const autoFit = useRef(true);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const [cursor, setCursor] = useState<{ x: number; y: number }>();
  const [space, setSpace] = useState(false);
  const drag = useRef<{
    x: number;
    y: number;
    startX: number;
    startY: number;
    pendingClick: boolean;
  } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const drawing = useDrawing(frame, view);
  const selected = useEditor((state) => state.selected);
  const opacity = useEditor((state) => state.opacity);
  const outline = useEditor((state) => state.outline);
  const tool = useEditor((state) => state.tool);
  const { image, ready, error, width, height } = useImage(
    file,
    frame.pageIndex,
    tool,
    gamma,
    stretch,
    onSize,
  );
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(base.current!);
    return () => observer.disconnect();
  }, []);
  function fit() {
    autoFit.current = true;
    if (!width || !height || !size.width || !size.height) return;
    const scale = Math.min(size.width / width, size.height / height) * 0.95;
    setView({ x: (size.width - width * scale) / 2, y: (size.height - height * scale) / 2, scale });
  }
  const gesture = drawing.gesture;
  useEffect(() => {
    if (tool !== 'B' && tool !== 'E') return;
    const canvasArea = surface.current!;
    function resizeBrush(event: WheelEvent) {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (drag.current || gesture.current || !event.deltaY) return;
      const delta = event.deltaY < 0 ? 1 : -1;
      useEditor.setState(({ size }) => ({ size: Math.max(1, Math.min(512, size + delta)) }));
    }
    // Для отмены масштабирования страницы Chrome нужен непассивный обработчик.
    canvasArea.addEventListener('wheel', resizeBrush, { passive: false });
    return () => canvasArea.removeEventListener('wheel', resizeBrush);
  }, [tool, gesture]);
  function zoom(x: number, y: number, scale: number) {
    autoFit.current = false;
    setView((old) => {
      const next = Math.max(0.001, Math.min(128, scale));
      return {
        x: x - ((x - old.x) * next) / old.scale,
        y: y - ((y - old.y) * next) / old.scale,
        scale: next,
      };
    });
  }
  useEffect(() => {
    // Размер панели может измениться во время разметки. Сохраняем ручной вид.
    if (autoFit.current) fit();
    function key(event: KeyboardEvent) {
      if (event.type === 'keyup' && event.code === 'Space') {
        setSpace(false);
        return;
      }
      if (!allowShortcut(event) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code === 'Space') {
        event.preventDefault();
        setSpace(event.type === 'keydown');
      }
      if (event.key === '0' && event.type === 'keydown') fit();
    }
    function reset() {
      setSpace(false);
      drag.current = null;
      drawing.cancel();
      setCursor(undefined);
    }
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
      window.removeEventListener('blur', reset);
    };
  }, [width, height, size]);
  useEffect(() => {
    if (!image || !image.width) return;
    prepareLayer(base.current!, size, view).drawImage(image, 0, 0);
  }, [image, size, view]);
  useEffect(() => {
    if (!ready) return;
    for (const canvas of [fills.current!, contours.current!]) {
      if (canvas === fills.current && (outline || opacity === 0)) continue;
      prepareLayer(canvas, size, view);
      render(canvas, project, frame, view.scale, canvas === fills.current, selected);
    }
  }, [ready, view, size, frame, project, selected, opacity, outline]);
  useEffect(() => {
    const canvas = overlay.current!;
    const ratio = devicePixelRatio;
    const w = Math.round(size.width * ratio),
      h = Math.round(size.height * ratio);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const context = canvas.getContext('2d')!;
    context.clearRect(0, 0, w, h);
    drawing.preview(context, cursor);
    if (!cross || !cursor) return;
    context.fillStyle = '#ffffffaa';
    context.fillRect(Math.floor(cursor.x * ratio), 0, 1, h);
    context.fillRect(0, Math.floor(cursor.y * ratio), w, 1);
  });
  return (
    <section className="viewer">
      <div
        ref={surface}
        className="surface"
        style={{ cursor: hand || space ? 'grab' : 'crosshair' }}
        onContextMenu={(e) => e.preventDefault()}
        onPointerCancel={() => {
          drag.current = null;
          drawing.cancel();
          setCursor(undefined);
        }}
        onWheel={(event) => {
          if (event.ctrlKey && (tool === 'B' || tool === 'E')) return;
          if (drag.current || drawing.gesture.current) return;
          const rect = event.currentTarget.getBoundingClientRect();
          zoom(
            event.clientX - rect.left,
            event.clientY - rect.top,
            view.scale * Math.exp(-event.deltaY * 0.0015),
          );
        }}
        onPointerDown={(event) => {
          if (!image) return;
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          if (event.button === 1 || event.button === 2 || (event.button === 0 && (space || hand))) {
            drag.current = {
              x: event.clientX - view.x,
              y: event.clientY - view.y,
              startX: event.clientX,
              startY: event.clientY,
              pendingClick: event.button === 2,
            };
            return;
          }
          drawing.down(event);
          setCursor({ x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY });
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          if (gesture.current) {
            drawing.cancel();
            setCursor(undefined);
          }
        }}
        onPointerUp={(event) => {
          const pan = drag.current;
          if (!pan) drawing.up(event);
          else if (
            pan.pendingClick &&
            event.button === 2 &&
            tool === 'V' &&
            Math.hypot(event.clientX - pan.startX, event.clientY - pan.startY) < 4
          ) {
            drawing.down(event);
          }
          setCursor({ x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY });
          drag.current = null;
        }}
        onPointerLeave={() => setCursor(undefined)}
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setCursor({ x: event.clientX - rect.left, y: event.clientY - rect.top });
          if (!drag.current) drawing.move(event);
          if (drag.current) {
            // Отложим удаление вершины до отпускания ПКМ, чтобы отличить клик от сдвига.
            const pan = drag.current;
            if (
              pan.pendingClick &&
              Math.hypot(event.clientX - pan.startX, event.clientY - pan.startY) < 4
            )
              return;
            pan.pendingClick = false;
            autoFit.current = false;
            setView({
              ...view,
              x: event.clientX - pan.x,
              y: event.clientY - pan.y,
            });
          }
        }}
      >
        <canvas ref={base} style={{ filter }} />
        <canvas
          ref={fills}
          style={{
            opacity: outline || opacity === 0 ? 0 : project.mode === 'semantic' ? opacity / 100 : 1,
          }}
        />
        <canvas ref={contours} />
        <canvas ref={overlay} />
        {(!image || error) && <p>{diagnostic(error || '') || t('Загрузка изображения…')}</p>}
      </div>
      <footer>
        <button title={t('Вписать изображение в окно (0)')} onClick={fit}>
          {t('Вписать (0)')}
        </button>
        <button onClick={() => zoom(size.width / 2, size.height / 2, 1)}>100%</button>
        <b>{+(view.scale * 100).toFixed(1)}%</b>
        <span>
          {width} × {height}
        </span>
        <span className="coordinates">
          {cursor
            ? `X ${Math.floor((cursor.x - view.x) / view.scale)} · Y ${Math.floor((cursor.y - view.y) / view.scale)}`
            : 'X — · Y —'}
        </span>
        <ToolHint space={space} hasClasses={!!project.classTemplate.classes.length} />
      </footer>
    </section>
  );
}
