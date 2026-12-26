import { useSegmentation, rectangle, mark, predict } from '../store/segmentation';
import { useEffect, useRef } from 'react';
import type { PointerEvent } from 'react';
import type { Annotation, Frame, Point, Polygon, Project, SparseMask } from '../core/model/types';
import { contains, polygonBounds, raster } from '../core/geometry/contours';
import { locate, editRing, translate, type Handle } from '../core/geometry/edit';
import { blank, stamp, line, maskRow, type Box } from '../core/mask/binary';
import { useEditor, geometry, finish, paint, select } from '../store/editor';

type View = Point & { scale: number };
// Слои одного окна делят лимит. При смене кадра прошлые растры больше не нужны.
type LayerCache = {
  frame: Frame;
  bytes: number;
  paths: WeakMap<Polygon[], Path2D>;
  bounds: WeakMap<Polygon[], Box>;
  mergedMasks: WeakMap<Polygon[], SparseMask>;
  large?: { polygons: Polygon[]; mask: SparseMask };
};
const cache = new WeakMap<HTMLElement, LayerCache>();

function visibleMask(context: CanvasRenderingContext2D, polygons: Polygon[], layers: LayerCache) {
  let bounds = layers.bounds.get(polygons);
  if (!bounds) {
    bounds = polygonBounds(polygons);
    if (!bounds) return;
    layers.bounds.set(polygons, bounds);
  }
  // Для контура нужны соседние пиксели за границей видимого окна.
  const { a, d, e, f } = context.getTransform();
  const left = Math.max(bounds.x, Math.floor(-e / a) - 2);
  const top = Math.max(bounds.y, Math.floor(-f / d) - 2);
  const right = Math.min(bounds.x + bounds.width, Math.ceil((context.canvas.width - e) / a) + 2);
  const bottom = Math.min(bounds.y + bounds.height, Math.ceil((context.canvas.height - f) / d) + 2);
  if (left >= right || top >= bottom) return;
  const previous =
    layers.large?.polygons === polygons ? layers.large.mask : layers.mergedMasks.get(polygons);
  if (
    previous &&
    previous.x <= left &&
    previous.y <= top &&
    previous.x + previous.width >= right &&
    previous.y + previous.height >= bottom
  )
    return previous;

  // Запас позволяет сдвигать окно без растеризации на каждом движении.
  const x = Math.max(bounds.x, left - 256);
  const y = Math.max(bounds.y, top - 256);
  const width = Math.min(bounds.x + bounds.width, right + 256) - x;
  const height = Math.min(bounds.y + bounds.height, bottom + 256) - y;
  if (previous && layers.mergedMasks.delete(polygons)) layers.bytes -= previous.data.byteLength;
  if (layers.large?.polygons === polygons) delete layers.large;
  const mask = raster(polygons, blank(x, y, width, height));
  if (layers.bytes + mask.data.byteLength <= 32 * 1024 * 1024) {
    layers.mergedMasks.set(polygons, mask);
    layers.bytes += mask.data.byteLength;
  } else {
    // Одно крупное окно обслуживает оба слоя даже при показе кадра целиком.
    layers.large = { polygons, mask };
  }
  return mask;
}
function path(polygons: Polygon[]) {
  const outline = new Path2D();
  for (const poly of polygons)
    for (const ring of [poly.outer, ...poly.holes]) {
      ring.forEach(({ x, y }, i) => (i ? outline.lineTo(x, y) : outline.moveTo(x, y)));
      outline.closePath();
    }
  return outline;
}
function cachedPath(paths: WeakMap<Polygon[], Path2D>, shape: Polygon[]) {
  let outline = paths.get(shape);
  if (!outline) {
    outline = path(shape);
    paths.set(shape, outline);
  }
  return outline;
}

function fillMask(context: CanvasRenderingContext2D, mask: SparseMask) {
  const transform = context.getTransform();
  context.save();
  context.resetTransform();
  const { a, d, e, f } = transform;
  // Горизонтальные серии не требуют построения полигонов для заливки.
  const firstRow = Math.max(0, Math.floor(-f / d) - mask.y);
  const endRow = Math.min(mask.height, Math.ceil((context.canvas.height - f) / d) - mask.y);
  const firstCol = Math.max(0, Math.floor(-e / a) - mask.x);
  const endCol = Math.min(
    mask.width,
    Math.ceil(((context.canvas.width ?? Infinity) - e) / a) - mask.x,
  );
  for (let y = firstRow; y < endRow; y++) {
    const top = Math.round((mask.y + y) * d + f);
    const bottom = Math.round((mask.y + y + 1) * d + f);
    if (top === bottom || bottom <= 0 || top >= context.canvas.height) continue;
    const row = maskRow(mask, y).subarray(0, Math.max(0, endCol));
    for (let start = row.indexOf(1, firstCol); start >= 0;) {
      const zero = row.indexOf(0, start);
      const end = zero < 0 ? row.length : zero;
      const left = Math.round((mask.x + start) * a + e);
      context.fillRect(left, top, Math.round((mask.x + end) * a + e) - left, bottom - top);
      start = row.indexOf(1, end);
    }
  }
  context.restore();
}
// Рисуем только открытые стороны серий. Путь одной строки ограничен шириной кадра.
function strokeMask(context: CanvasRenderingContext2D, mask: SparseMask) {
  const { a, d, e, f } = context.getTransform();
  const { x, y, width, height } = mask;
  const left = Math.max(0, Math.floor(-e / a) - x - 1);
  const right = Math.min(width, Math.ceil((context.canvas.width - e) / a) - x + 1);
  const top = Math.max(0, Math.floor(-f / d) - y - 1);
  const bottom = Math.min(height, Math.ceil((context.canvas.height - f) / d) - y + 1);
  if (left >= right) return;
  for (let row = top; row < bottom; row++) {
    const data = maskRow(mask, row);
    const pixels = data.subarray(0, right);
    const above = row ? maskRow(mask, row - 1) : undefined;
    const below = row + 1 < height ? maskRow(mask, row + 1) : undefined;
    const outline = new Path2D();
    const py = y + row;
    for (let start = pixels.indexOf(1, left); start >= 0;) {
      const zero = pixels.indexOf(0, start);
      const end = zero < 0 ? right : zero;
      if (!start || !data[start - 1]) {
        outline.moveTo(x + start, py);
        outline.lineTo(x + start, py + 1);
      }
      if (end === width || !data[end]) {
        outline.moveTo(x + end, py);
        outline.lineTo(x + end, py + 1);
      }
      for (const side of [0, 1]) {
        const neighbor = side ? below : above;
        let col = start;
        while (col < end) {
          while (col < end && neighbor?.[col]) col++;
          const first = col;
          while (col < end && !neighbor?.[col]) col++;
          if (first < col) {
            outline.moveTo(x + first, py + side);
            outline.lineTo(x + col, py + side);
          }
        }
      }
      start = pixels.indexOf(1, end);
    }
    context.stroke(outline);
  }
}
export function render(
  canvas: HTMLCanvasElement,
  project: Project,
  frame: Frame,
  scale: number,
  fill: boolean,
  selected: string[],
) {
  const context = canvas.getContext('2d')!;
  const owner = canvas.parentElement ?? canvas;
  let activeCache = cache.get(owner);
  if (activeCache?.frame !== frame) {
    activeCache = {
      frame,
      bytes: 0,
      bounds: new WeakMap(),
      paths: new WeakMap(),
      mergedMasks: new WeakMap(),
    };
    cache.set(owner, activeCache);
  }
  const { paths } = activeCache;
  const colors = new Map(project.classTemplate.classes.map((label) => [label.id, label.color]));
  const selection = new Set(selected);
  const { opacity, outline: showOutline } = useEditor.getState();
  for (const item of frame.annotations) {
    if (!item.visible) continue;
    const active = selection.has(item.id);
    if (!fill && project.mode === 'semantic' && !active && !showOutline) continue;
    const color = colors.get(item.classId) ?? '#ffffff';
    let mask = item.mask;
    if (!mask && item.polygons && item.polygons.length > 1) {
      mask = visibleMask(context, item.polygons, activeCache);
      if (!mask) continue;
    }
    if (fill) {
      context.fillStyle = color;
      context.globalAlpha = project.mode === 'semantic' ? 1 : opacity / 100;
      if (mask) fillMask(context, mask);
      else context.fill(cachedPath(paths, item.polygons!), 'evenodd');
    } else {
      context.lineWidth = (active ? 2 : 1) / scale;
      context.strokeStyle = active ? 'white' : color;
      if (mask) strokeMask(context, mask);
      else context.stroke(cachedPath(paths, item.polygons!));
      if (active && item.polygons) {
        context.fillStyle = color;
        const radius = 3.5 / scale;
        for (const poly of item.polygons)
          for (const ring of [poly.outer, ...poly.holes])
            for (const p of ring) {
              context.fillRect(p.x - radius, p.y - radius, radius * 2, radius * 2);
              context.strokeRect(p.x - radius, p.y - radius, radius * 2, radius * 2);
            }
      }
    }
  }
}
type Gesture =
  | { corner: Point }
  | { item: Annotation; start: Point; handle?: Handle }
  | { ink: Point[]; preview: HTMLCanvasElement };
export function useDrawing(frame: Frame, view: View) {
  const gesture = useRef<Gesture | null>(null);
  const tool = useEditor((state) => state.tool);
  const selected = useEditor((state) => state.selected);
  const points = useEditor((state) => state.points);
  const size = useEditor((state) => state.size);
  const shape = useEditor((state) => state.shape);
  const active = frame.annotations.find((item) => item.id === selected[0]);
  const mode = useSegmentation((state) => state.mode);
  const box = useSegmentation((state) => state.box);
  const fg = useSegmentation((state) => state.fg);
  const bg = useSegmentation((state) => state.bg);
  const result = useSegmentation((state) => state.result);
  const busy = useSegmentation((state) => state.busy);
  const ready = useSegmentation((state) => state.ready);
  const marking = tool === 'G' && mode !== 'box';
  const brush = tool === 'B' || tool === 'E' || marking;
  const tip = marking ? 'circle' : shape;
  useEffect(() => {
    gesture.current = null;
  }, [tool, frame, selected, size, shape]);
  function position(cursor: Point) {
    return {
      x: Math.min(frame.width, Math.max(0, (cursor.x - view.x) / view.scale)),
      y: Math.min(frame.height, Math.max(0, (cursor.y - view.y) / view.scale)),
    };
  }
  function at(event: PointerEvent) {
    const rect = event.currentTarget.getBoundingClientRect();
    return position({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  }
  function extend(p: Point) {
    const current = gesture.current;
    if (!current || !('ink' in current)) return;
    const previous = current.ink.at(-1) ?? p;
    current.ink.push(p);
    const context = current.preview.getContext('2d')!;
    context.fillStyle = tool === 'E' || (marking && mode === 'bg') ? '#ff6655' : '#58ebcf';
    const rows = stamp(size, tip);
    line(previous, p, (x, y) => {
      for (const row of rows) {
        const left = Math.round(view.x + (x + row.start) * view.scale),
          top = Math.round(view.y + (y + row.offset) * view.scale);
        context.fillRect(
          left,
          top,
          Math.round(view.x + (x + row.end) * view.scale) - left,
          Math.round(view.y + (y + row.offset + 1) * view.scale) - top,
        );
      }
    });
  }
  function down(event: PointerEvent) {
    if (!frame.width || event.button === 1) return;
    const p = at(event);
    const tolerance = 7 / view.scale;
    if (tool === 'V') {
      if (active?.visible && !active.locked && active.polygons && !event.shiftKey) {
        const handle = locate(active.polygons, p, tolerance);
        if (handle) {
          if (event.altKey || event.button === 2) {
            if (!handle.edge) geometry({ polygons: editRing(active.polygons, handle) }, active);
          } else gesture.current = { item: active, start: p, handle };
          return;
        }
      }
      if (event.button !== 0) return;
      const hit = frame.annotations
        .slice()
        .reverse()
        .find((item) => item.visible && contains(item, p));
      if (hit === active && hit?.polygons && !hit.locked && !event.shiftKey)
        gesture.current = { item: hit, start: p };
      else select(hit?.id ?? '', !!hit && (event.shiftKey || event.ctrlKey));
      return;
    }
    if (event.button !== 0) return;
    if (tool === 'G' || tool === 'W') {
      if (!ready || busy) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const x = (event.clientX - rect.left - view.x) / view.scale,
        y = (event.clientY - rect.top - view.y) / view.scale;
      if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return;
      if (tool === 'W') {
        void predict(p);
        return;
      }
      if (mode === 'box') {
        gesture.current = { corner: p };
        return;
      }
    }
    if (brush) {
      const rect = event.currentTarget.getBoundingClientRect();
      const x = (event.clientX - rect.left - view.x) / view.scale,
        y = (event.clientY - rect.top - view.y) / view.scale;
      if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return;
      const preview = document.createElement('canvas');
      preview.width = event.currentTarget.clientWidth;
      preview.height = event.currentTarget.clientHeight;
      gesture.current = { ink: [], preview };
      extend(p);
    } else if (tool === 'N' || tool === 'cut') {
      if (points.length >= 3 && Math.hypot(points[0]!.x - p.x, points[0]!.y - p.y) <= tolerance)
        finish();
      else useEditor.setState({ points: [...points, p] });
    }
  }
  function moved(current: Extract<Gesture, { item: Annotation }>, p: Point) {
    const polygons = current.item.polygons!;
    return current.handle
      ? editRing(polygons, current.handle, p)
      : translate(
          polygons,
          p.x - current.start.x,
          p.y - current.start.y,
          frame.width,
          frame.height,
        );
  }
  function up(event: PointerEvent) {
    const current = gesture.current;
    if (!current) return;
    const p = at(event);
    if ('corner' in current) rectangle(current.corner, p);
    else if ('ink' in current) {
      extend(p);
      if (marking) mark(current.ink, frame.width, frame.height);
      else paint(current.ink);
    } else if (current.handle?.edge || p.x !== current.start.x || p.y !== current.start.y)
      geometry({ polygons: moved(current, p) }, current.item);
    gesture.current = null;
  }
  function preview(context: CanvasRenderingContext2D, cursor?: Point) {
    const current = gesture.current;
    context.save();
    context.scale(devicePixelRatio, devicePixelRatio);
    context.imageSmoothingEnabled = false;
    if (current && 'ink' in current) {
      context.globalAlpha = 0.6;
      context.drawImage(current.preview, 0, 0);
      context.globalAlpha = 1;
    }
    context.translate(view.x, view.y);
    context.scale(view.scale, view.scale);
    context.lineWidth = 1.5 / view.scale;
    context.strokeStyle = '#ffdf75';
    const p = cursor ? position(cursor) : undefined;
    if (tool === 'G') {
      for (const [mask, color] of [
        [result, '#42baff88'],
        [fg, '#58ebcf'],
        [bg, '#ff6655'],
      ] as const) {
        if (!mask?.width) continue;
        context.fillStyle = color;
        fillMask(context, mask);
      }
      if (current && 'corner' in current && p)
        context.strokeRect(
          current.corner.x,
          current.corner.y,
          p.x - current.corner.x,
          p.y - current.corner.y,
        );
      else if (box) context.strokeRect(box.x, box.y, box.width, box.height);
    }
    if (current && 'item' in current && p) context.stroke(path(moved(current, p)));
    if (points.length) {
      context.beginPath();
      points.forEach(({ x, y }, i) => (i ? context.lineTo(x, y) : context.moveTo(x, y)));
      if (p) context.lineTo(p.x, p.y);
      context.stroke();
      context.fillStyle = '#ffdf75';
      for (const point of points)
        context.fillRect(
          point.x - 3 / view.scale,
          point.y - 3 / view.scale,
          6 / view.scale,
          6 / view.scale,
        );
    }
    if (brush && p) {
      const rows = stamp(size, tip);
      context.beginPath();
      for (const side of [0, 1]) {
        for (const row of side ? rows.slice().reverse() : rows) {
          const x = Math.floor(p.x) + (side ? row.end : row.start),
            y = Math.floor(p.y) + row.offset;
          context.lineTo(x, y + side);
          context.lineTo(x, y + 1 - side);
        }
      }
      context.closePath();
      context.strokeStyle = '#101720';
      context.lineWidth = 3 / view.scale;
      context.stroke();
      context.strokeStyle = tool === 'E' ? '#ff8877' : '#ffffff';
      context.lineWidth = 1.5 / view.scale;
      context.stroke();
    }
    context.restore();
  }
  return {
    down,
    up,
    preview,
    move: (event: PointerEvent) => extend(at(event)),
    cancel: () => {
      gesture.current = null;
    },
    gesture,
  };
}
