/**
 * 设置密钥加解密：使用 AES-256-GCM 保护 API Key，并生成可展示的掩码。
 *
 * v2 密文只依赖 EDUPI_SETTINGS_SECRET 派生主密钥，并绑定 AAD（账号|Provider|KeyId），
 * 避免容器迁移后 hostname 变化导致所有密钥不可用，也避免把 A 账号的密文挪到 B 账号后仍能解开。
 * v1 密文继续兼容解密，由迁移脚本或首次读取时懒升级。
 */

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { hostname, userInfo } from 'node:os';

type KeyVersion = 'v1' | 'v2';

function legacyMachineSecret(): string {
  return `${hostname()}|${userInfo().username}|edupi-local-settings-v1|${process.env.EDUPI_SETTINGS_SECRET ?? ''}`;
}

function deriveKey(version: KeyVersion): Buffer {
  if (version === 'v2') {
    const secret = process.env.EDUPI_SETTINGS_SECRET?.trim();
    if (secret) {
      return scryptSync(secret, 'edupi-model-settings-v2', 32);
    }
    // 开发环境未配置主密钥时退回 v1 派生，保证本机可启动；生产环境必须显式配置。
    return scryptSync(legacyMachineSecret(), 'edupi-model-settings', 32);
  }
  return scryptSync(legacyMachineSecret(), 'edupi-model-settings', 32);
}

/**
 * 用主密钥派生 AES-256-GCM 密钥并加密明文密钥。
 * @param plain 明文 API Key。
 * @param aad 可选的附加认证数据，用于把密文绑定到账号/Provider/KeyId。
 * @returns 可持久化的版本化密文。
 */
export function encryptSecret(plain: string, aad?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey('v2'), iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2.${[iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.')}`;
}

function tryDecrypt(key: Buffer, ivPart: string, tagPart: string, dataPart: string, aad?: string): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart, 'base64url'));
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]).toString('utf8');
}

/**
 * 解密设置存储中的密钥；密钥缺失或密文损坏时抛错，由调用方转成可展示提示。
 * @param payload 已保存的密文（v2 或 v1）。
 * @param aad 创建 v2 密文时使用的附加认证数据。
 * @returns 明文 API Key。
 */
export function decryptSecret(payload: string, aad?: string): string {
  const parts = payload.split('.');
  const version: KeyVersion = parts[0] === 'v2' ? 'v2' : 'v1';
  const [ivPart, tagPart, dataPart] = version === 'v2' ? parts.slice(1) : parts;
  if (!ivPart || !tagPart || !dataPart) throw new Error('密钥格式无效，请重新保存');

  const candidates = version === 'v2'
    ? [deriveKey('v2'), deriveKey('v1')]
    : [deriveKey('v1')];
  for (const key of candidates) {
    try {
      return tryDecrypt(key, ivPart, tagPart, dataPart, version === 'v2' ? aad : undefined);
    } catch {
      // 尝试下一个兼容密钥
    }
  }
  throw new Error('无法解密密钥（主密钥不匹配或密文损坏），请重新保存');
}

/**
 * 生成只保留少量首尾字符的密钥掩码。
 * @param secret 明文密钥。
 * @returns 用于界面展示的掩码。
 */
export function maskSecret(secret: string): string {
  if (!secret) return '未配置';
  if (secret.length <= 8) return '••••••••';
  return `${secret.slice(0, 3)}••••••${secret.slice(-4)}`;
}
