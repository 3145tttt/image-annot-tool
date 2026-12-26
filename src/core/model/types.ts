export type Point = { x: number; y: number };

export type Polygon = {
  outer: Point[];
  holes: Point[][];
};

export type SparseMask = {
  x: number;
  y: number;
  width: number;
  height: number;
  data: Uint8Array;
};

export type AttributeDefinition = { name: string } & (
  | { type: 'checkbox' | 'text' | 'number' }
  | { type: 'select'; options: string[] }
);

export type AnnotationClass = {
  // Ноль зарезервирован для фона.
  id: number;
  name: string;
  color: `#${string}`;
  hotkey?: '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
  attributes: AttributeDefinition[];
};

export type ClassTemplate = {
  classes: AnnotationClass[];
  locked?: boolean;
};

export type Annotation = {
  id: string;
  classId: number;
  zOrder: number;
  visible: boolean;
  locked: boolean;
  occluded: boolean;
  crowd: boolean;
  attributes: Record<string, string | number | boolean>;
} & ({ polygons: Polygon[]; mask?: SparseMask } | { mask: SparseMask; polygons?: Polygon[] });

export type Frame = {
  id: string;
  fileName: string;
  pageIndex?: number;
  width: number;
  height: number;
  status: 'unannotated' | 'inProgress' | 'done';
  annotations: Annotation[];
};

export type Project = {
  name: string;
  classTemplate: ClassTemplate;
  frames: Frame[];
  mode: 'instance' | 'semantic';
};
