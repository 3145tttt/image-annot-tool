import { expectTypeOf, test } from 'vitest';
import type { Annotation, SparseMask } from '../model/types';
import type { InteractiveSegmentationProvider, SegmentationPrompt } from '../segmentation/types';

test('аннотация требует маску, полигоны или оба представления', () => {
  type WithoutGeometry = Omit<Annotation, 'mask' | 'polygons'>;
  expectTypeOf<WithoutGeometry>().not.toMatchTypeOf<Annotation>();
  expectTypeOf<WithoutGeometry & { mask: SparseMask }>().toMatchTypeOf<Annotation>();
  expectTypeOf<WithoutGeometry & { polygons: [] }>().toMatchTypeOf<Annotation>();
});

test('провайдер принимает четыре вида подсказок и возвращает разреженную маску', () => {
  expectTypeOf<SegmentationPrompt['kind']>().toEqualTypeOf<'box' | 'points' | 'scribbles' | 'seed'>();
  expectTypeOf<InteractiveSegmentationProvider['predict']>().returns.toEqualTypeOf<
    Promise<SparseMask>
  >();
});
