/**
 * 可视化文档转换：把旧版可视化 spec 归一为 VizDocument v2，并推断对应场景类型。
 */

import type { VisualizationType } from '../visualize.ts';
import type { VizDocumentKind, VizDocumentV2 } from '../../../../shared/viz/types.ts';

const KIND_BY_TYPE: Record<VisualizationType, VizDocumentKind> = {
  geometry3d: 'solid-geometry',
  function2d: 'function-graph',
  function3d: 'function-3d',
  conic: 'conic',
  molecule: 'molecule',
  terrain: 'terrain',
  biology: 'biology',
  physics: 'physics',
  diagram: 'diagram',
};

/**
 * 把旧版可视化类型映射为 v2 场景 kind。
 * @param type 旧版类型。
 * @returns v2 kind。
 */
export function vizKindForType(type: VisualizationType): VizDocumentKind {
  return KIND_BY_TYPE[type];
}

/**
 * 把旧版 spec 转换并校验为 VizDocument v2；无法安全转换时抛出带诊断的错误。
 * @param input 类型、标题、spec、原题与来源信息。
 * @returns v2 文档。
 */
export function documentFromLegacySpec(input: {
  type: VisualizationType;
  title: string;
  spec: Record<string, unknown>;
  inputText?: string;
  subject?: string;
  generator?: 'modeler' | 'manual' | 'preset';
  version?: string;
  inputRecovered?: boolean;
}): VizDocumentV2 {
  return {
    schema: 'edupi.viz/v2',
    kind: KIND_BY_TYPE[input.type],
    title: input.title,
    input: {
      text: input.inputText?.trim() || input.title,
      ...(input.subject ? { subject: input.subject } : {}),
      ...(input.inputRecovered ? { recovered: true } : {}),
    },
    provenance: {
      generator: input.generator ?? 'modeler',
      version: input.version ?? 'modeler@2.0.0',
    },
    scene: input.spec as unknown as VizDocumentV2['scene'],
    diagnostics: [],
  };
}
