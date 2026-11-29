/**
 * 前端表达式工具：安全求值用户输入的函数表达式。
 */

import {
  compileExpression,
  evaluateNode,
  parseExpression,
  serializeExpression,
  collectVariables,
  substituteVariables,
  substituteFunctions,
  isBuiltinFunction,
  ExpressionError,
} from '../../../shared/expression';
import type {
  ExprNode,
  FunctionDefinition,
  ExpressionEvaluator,
} from '../../../shared/expression';

export {
  compileExpression,
  evaluateNode,
  parseExpression,
  serializeExpression,
  collectVariables,
  substituteVariables,
  substituteFunctions,
  isBuiltinFunction,
  ExpressionError,
};
export type { ExprNode, FunctionDefinition, ExpressionEvaluator };

/**
 * 在给定 x 值上求函数表达式。
 * @param expression 表达式文本。
 * @param value 自变量 x。
 * @returns 数值结果。
 */
export function evaluateFunction(expression: string, value: number): number {
  return compileExpression(expression)(value);
}
