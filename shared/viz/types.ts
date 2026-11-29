/**
 * 统一可视化协议：定义 VizPlan v2 文档、各场景、渲染模型与诊断信息类型。
 */

export type VizDocumentKind =
  | 'function-graph'
  | 'conic'
  | 'function-3d'
  | 'solid-geometry'
  | 'molecule'
  | 'terrain'
  | 'biology'
  | 'physics'
  | 'diagram';

export type VizDiagnosticSeverity = 'info' | 'warning' | 'error';

/** 单条校验/渲染诊断；severity 为 error 时文档不得进入渲染。 */
export interface VizDiagnostic {
  code: string;
  severity: VizDiagnosticSeverity;
  message: string;
  hint?: string;
  path?: string;
}

/** 函数定义：body 为普通表达式时使用，piecewise 存在时按条件分支求值。 */
export interface FunctionDefinitionV2 {
  name: string;
  params: string[];
  body: string;
  display: string;
  piecewise?: { when: string; then: string }[];
  domain?: [number, number];
}

export interface CurveRef {
  def: string;
  role: 'primary' | 'secondary' | 'reference';
  visible: boolean;
}

export interface Parameter {
  name: string;
  min: number;
  max: number;
  step: number;
  value: number;
}

export interface ViewSpec {
  x: [number, number];
  y?: [number, number];
  mode: 'auto' | 'fixed';
}

export type FeatureSpec =
  | { kind: 'roots'; of: string[]; expected?: number; limit?: number }
  | { kind: 'intersections'; of: [string, string]; limit?: number }
  | { kind: 'extrema'; of: string[]; limit?: number }
  | { kind: 'endpoints'; of: string[] };

export type Boundary =
  | { kind: 'constant'; value: number }
  | { kind: 'function'; def: string };

export type RegionSpec =
  | { kind: 'between'; lower: Boundary; upper: Boundary; role: 'solution' }
  | { kind: 'condition'; condition: string; axis: 'x' | 'y'; role: 'solution' };

/** 函数图像场景：定义、可见曲线、参数、视口、特征点和区域共同决定渲染结果。 */
export interface FunctionGraphScene {
  definitions: FunctionDefinitionV2[];
  curves: CurveRef[];
  parameters: Parameter[];
  view: ViewSpec;
  features: FeatureSpec[];
  regions: RegionSpec[];
}

/** 圆锥曲线场景：expression 为隐式方程，view 为搜索与展示范围。 */
export interface ConicScene {
  expression: string;
  label: string;
  view: ViewSpec;
}

export interface Point3D {
  id: string;
  coord: [number, number, number];
}

export interface AuxiliarySpec {
  kind: 'plane' | 'line' | 'perpendicular' | 'mark';
  points: string[];
  style?: { color?: string; opacity?: number; dash?: boolean };
  reason?: string;
}

/** 立体几何场景：点、棱、面及辅助线/截面。 */
export interface SolidGeometryScene {
  points: Point3D[];
  edges: [string, string][];
  faces: string[][];
  auxiliary: AuxiliarySpec[];
  labels: boolean;
}

/** 分子场景：保存 XYZ/SDF/MOL 原始数据与展示样式。 */
export interface MoleculeScene {
  format: 'xyz' | 'sdf' | 'mol';
  style: 'stick' | 'sphere' | 'line';
  data: string;
}

/** 三维函数/地形场景：可用表达式生成网格，也可直接给出网格数据。 */
export interface SurfaceScene {
  expression?: string;
  grid?: number[][];
  range: [number, number];
}

export interface BiologyPart {
  id: string;
  label: string;
  coord: [number, number, number];
  radius: number;
  color: string;
}

/** 生物结构场景：由带位置、半径和颜色的部件组成。 */
export interface BiologyScene {
  parts: BiologyPart[];
}

export type DiagramElement =
  | { kind: 'line'; from: [number, number]; to: [number, number]; label?: string; color?: string }
  | { kind: 'arrow'; from: [number, number]; to: [number, number]; label?: string; color?: string }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; label?: string; rotate?: number; color?: string }
  | { kind: 'circle'; x: number; y: number; r: number; label?: string; color?: string }
  | { kind: 'text'; x: number; y: number; text: string; color?: string };

/** 通用示意图场景：仅允许基础图元，不接受任意 HTML/样式。 */
export interface DiagramScene {
  elements: DiagramElement[];
}

/** 统一可视化文档 v2：顶层元数据、来源、场景和诊断，是持久化与渲染的契约。 */
export interface VizDocumentV2 {
  schema: 'edupi.viz/v2';
  kind: VizDocumentKind;
  title: string;
  input: {
    text: string;
    subject?: string;
    /** 旧记录没有原题文本时，用标题回填并标记，避免伪装成原题。 */
    recovered?: boolean;
  };
  provenance: {
    generator: 'modeler' | 'manual' | 'preset';
    version: string;
    questionHash?: string;
  };
  scene:
    | FunctionGraphScene
    | ConicScene
    | SolidGeometryScene
    | MoleculeScene
    | SurfaceScene
    | BiologyScene
    | DiagramScene;
  diagnostics: VizDiagnostic[];
}

export interface RenderPoint {
  x: number;
  y: number;
  label?: string;
  kind: 'root' | 'intersection' | 'extremum' | 'endpoint';
}

export interface RenderCurve {
  id: string;
  label: string;
  role: CurveRef['role'];
  segments: { x: number; y: number }[][];
}

export interface RenderRegion {
  polygon: { x: number; y: number }[];
  role: 'solution';
}

export interface ConicSegment {
  from: { x: number; y: number };
  to: { x: number; y: number };
}

/** 笛卡尔渲染模型：编译后的视口、曲线、区域、特征点和圆锥曲线线段。 */
export interface CartesianRenderModel {
  view: { x: [number, number]; y: [number, number] };
  curves: RenderCurve[];
  points: RenderPoint[];
  regions: RenderRegion[];
  conicSegments: ConicSegment[];
  diagnostics: VizDiagnostic[];
}

export class VizPlanError extends Error {
  code: string;
  diagnostics: VizDiagnostic[];

  constructor(code: string, message: string, diagnostics: VizDiagnostic[] = []) {
    super(message);
    this.name = 'VizPlanError';
    this.code = code;
    this.diagnostics = diagnostics;
  }
}
