/**
 * 用户自带模型相关的领域错误：路由层统一映射 HTTP 状态与错误码。
 */

export class UserModelError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = code;
  }
}

export class ModelNotConfiguredError extends UserModelError {
  constructor(message = '尚未配置模型或 API Key，请先在“我的模型”完成配置') {
    super(message, 409, 'MODEL_NOT_CONFIGURED');
  }
}

export class BudgetExceededError extends UserModelError {
  constructor(monthlyBudget: number, monthCost: number) {
    super(
      `本月模型费用 $${monthCost.toFixed(4)} 已达到预算上限 $${monthlyBudget.toFixed(2)}，请调高预算或下月再试`,
      402,
      'BUDGET_EXCEEDED',
    );
  }
}

export class ModelKeyNotFoundError extends UserModelError {
  constructor(message = '密钥不存在') {
    super(message, 404, 'KEY_NOT_FOUND');
  }
}

export class FeatureDisabledError extends UserModelError {
  constructor(message = '用户自带模型功能当前未开启') {
    super(message, 409, 'FEATURE_DISABLED');
  }
}

export class UnsafeBaseUrlError extends UserModelError {
  constructor(message = 'Base URL 不符合安全要求') {
    super(message, 400, 'UNSAFE_BASE_URL');
  }
}

export class ModelTestFailedError extends UserModelError {
  constructor(message: string) {
    super(message, 422, 'MODEL_TEST_FAILED');
  }
}

export class RateLimitError extends UserModelError {
  constructor(message = '操作过于频繁，请稍后再试') {
    super(message, 429, 'RATE_LIMITED');
  }
}
