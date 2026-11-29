/**
 * 自定义模型 Base URL 的安全边界：只允许公网 HTTPS，拒绝内网、元数据地址与 IP 直连。
 * 官方 Provider 地址视为可信；管理员平台作用域可配置自定义端点。
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { allowCustomBaseUrl, allowLocalModel, MODEL_BASE_URL_ALLOWED_HOSTS } from '../config.ts';
import { findProvider } from './providers.ts';
import { SYSTEM_SCOPE } from './store.ts';
import { UnsafeBaseUrlError } from './errors.ts';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);
const WHITELIST = new Set(MODEL_BASE_URL_ALLOWED_HOSTS);

function normalized(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function hostMatches(hostname: string, rule: string): boolean {
  const host = hostname.toLowerCase();
  return host === rule || host.endsWith(`.${rule}`);
}

function ipv4Private(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function ipv6Private(ip: string): boolean {
  const value = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (value === '::' || value === '::1') return true;
  if (value.startsWith('fc') || value.startsWith('fd')) return true;
  if (/^fe[89ab]/.test(value)) return true;
  if (value.startsWith('ff')) return true;
  const mapped = /^::ffff:(127\.|10\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(value);
  return mapped;
}

function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return ipv4Private(address);
  if (family === 6) return ipv6Private(address);
  return true;
}

function assertHostAllowed(hostname: string): void {
  if (WHITELIST.size === 0) return;
  if (![...WHITELIST].some((rule) => hostMatches(hostname, rule))) {
    throw new UnsafeBaseUrlError('该域名不在允许的模型端点白名单中');
  }
}

/**
 * 校验用户自填 Base URL；DNS 每次调用都会重新解析，降低 rebinding 风险。
 * @param raw 原始 URL。
 * @returns 解析后的 URL。
 */
export async function assertSafeBaseUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeBaseUrlError('Base URL 格式不正确');
  }
  if (url.username || url.password) throw new UnsafeBaseUrlError('Base URL 不允许携带用户名密码');
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const local = allowLocalModel() && LOOPBACK.has(hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new UnsafeBaseUrlError('自定义 Base URL 只允许 HTTPS');
  }
  if (url.port && url.port !== '443' && !local) {
    if (![...WHITELIST].some((rule) => hostMatches(hostname, rule))) {
      throw new UnsafeBaseUrlError('自定义 Base URL 只允许 443 端口');
    }
  }
  assertHostAllowed(hostname);
  if (local) return url;
  if (isIP(hostname)) throw new UnsafeBaseUrlError('不允许使用 IP 直连地址');
  let addresses: { address: string }[];
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    throw new UnsafeBaseUrlError('无法解析 Base URL 的域名');
  }
  if (addresses.some((item) => isPrivateAddress(item.address))) {
    throw new UnsafeBaseUrlError('Base URL 指向内网或保留地址，已拒绝');
  }
  return url;
}

/**
 * 校验某个 Provider 的 Base URL 是否可用：官方地址可信，自定义地址按用户开关和 SSRF 规则校验。
 * @param providerId Provider ID。
 * @param raw 待校验地址。
 * @param scope 账号作用域；平台作用域放行管理员配置。
 * @returns 规范化后的地址。
 */
export async function assertBaseUrlAllowed(
  providerId: string,
  raw: string,
  scope: string,
): Promise<string> {
  const provider = findProvider(providerId);
  if (!provider) throw new UnsafeBaseUrlError('Provider 不存在');
  const candidate = normalized(raw || provider.baseUrl);
  if (candidate === normalized(provider.baseUrl)) return candidate;
  if (scope === SYSTEM_SCOPE) return candidate;
  if (!allowCustomBaseUrl()) {
    throw new UnsafeBaseUrlError('自定义 Base URL 未开启；请联系管理员或选择官方端点');
  }
  await assertSafeBaseUrl(candidate);
  return candidate;
}

/**
 * 判断地址是否为 Provider 官方地址（不做 DNS 校验）。
 * @param providerId Provider ID。
 * @param raw 待判断地址。
 */
export function isOfficialBaseUrl(providerId: string, raw: string): boolean {
  const provider = findProvider(providerId);
  return Boolean(provider && normalized(raw) === normalized(provider.baseUrl));
}

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * 禁止重定向并限制响应体大小的出站请求封装；调用方仍需在每次请求前校验 Base URL。
 * @param input 请求地址。
 * @param init fetch 参数。
 */
export async function safeFetch(input: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, { ...init, redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) {
    throw new UnsafeBaseUrlError('模型端点返回了重定向，已拒绝跟随');
  }
  const length = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
    throw new UnsafeBaseUrlError('模型响应体超过 4MB 上限');
  }
  return response;
}

