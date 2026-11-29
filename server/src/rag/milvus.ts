/**
 * Milvus 数据访问：管理按账号隔离的集合、向量写入/删除以及 Dense+BM25 混合召回。
 */

import { DataType, MetricType, MilvusClient } from '@zilliz/milvus2-sdk-node';
import { currentLearnerId } from '../learning/context.ts';
import { MILVUS_TIMEOUT_MS, RAG_RETRY_MAX } from '../config.ts';
import { RagCallError } from './resilience.ts';

export const DIM = 1024;
export const LEGACY_COLLECTION = 'edu_chunks';

export type CollectionVersion = 'v1' | 'v2' | 'v3';

/** 每次调用读取环境变量，脚本内可临时切换；不要在模块顶层缓存 */
export function collectionVersion(): CollectionVersion {
  const value = (process.env.RAG_COLLECTION_VERSION ?? 'v1').trim().toLowerCase();
  if (value === 'v3') return 'v3';
  if (value === 'v2') return 'v2';
  return 'v1';
}

/**
 * 根据学习者 ID 选择隔离集合；兼容账号沿用旧集合名。
 * @param learnerId 学习者 ID。
 * @returns Milvus collection 名称。
 */
export function collectionFor(learnerId = currentLearnerId()): string {
  const safe = learnerId.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 120) || 'default';
  if (collectionVersion() === 'v3') {
    return learnerId === 'default' ? 'edu_chunks_v3' : `edu_chunks_v3_${safe}`;
  }
  if (collectionVersion() === 'v2') {
    return learnerId === 'default' ? 'edu_chunks_v2' : `edu_chunks_v2_${safe}`;
  }
  // 旧版本只有一个 collection，全部数据属于 default；保留它作为首个账号的集合，避免强制重建向量。
  if (learnerId === 'default') return LEGACY_COLLECTION;
  return `edu_chunks_${safe}`;
}

let client: MilvusClient | null = null;
/**
 * 返回单例 Milvus 客户端。
 * @returns 已配置认证和超时的客户端。
 */
export function milvus(): MilvusClient {
  if (!client) {
    client = new MilvusClient({
      address: process.env.MILVUS_ADDRESS ?? 'localhost:19530',
      timeout: MILVUS_TIMEOUT_MS,
      maxRetries: RAG_RETRY_MAX,
      retryDelay: 300,
      ...(process.env.MILVUS_TOKEN?.trim() ? { token: process.env.MILVUS_TOKEN.trim() } : {}),
      ...(process.env.MILVUS_USERNAME?.trim()
        ? {
            username: process.env.MILVUS_USERNAME.trim(),
            password: process.env.MILVUS_PASSWORD ?? '',
          }
        : {}),
    });
  }
  return client;
}

const ensured = new Map<string, Promise<void>>();

/**
 * 幂等创建集合、BM25 函数和 Dense/Sparse 索引，并缓存创建 Promise 防止并发重复建表。
 * @param learnerId 学习者 ID。
 */
export function ensureCollection(learnerId = currentLearnerId()): Promise<void> {
  const collection = collectionFor(learnerId);
  const existing = ensured.get(collection);
  if (existing) return existing;
  const promise = (async () => {
    const c = milvus();
    const exists = await c.hasCollection({ collection_name: collection });
    if (exists.value) return;
    const v3 = collectionVersion() === 'v3';
    const v2 = collectionVersion() === 'v2' || v3;
    const textField = v2
      ? { name: 'text', data_type: DataType.VarChar, max_length: 65535 }
      : {
          name: 'text',
          data_type: DataType.VarChar,
          max_length: 65535,
          enable_analyzer: true,
          enable_match: true,
          analyzer_params: { tokenizer: 'jieba', filter: ['cnalphanumonly'] },
        };
    const plainField = {
      name: 'text_plain',
      data_type: DataType.VarChar,
      max_length: 65535,
      enable_analyzer: true,
      enable_match: true,
      analyzer_params: { tokenizer: 'jieba', filter: ['cnalphanumonly'] },
    };
    const schema = [
      { name: 'chunk_id', data_type: DataType.VarChar, is_primary_key: true, max_length: 100 },
      textField,
      ...(v2 ? [plainField] : []),
      { name: 'sparse_vector', data_type: DataType.SparseFloatVector },
      { name: 'dense_vector', data_type: DataType.FloatVector, dim: DIM },
      { name: 'subject', data_type: DataType.VarChar, max_length: 32 },
      { name: 'source_id', data_type: DataType.VarChar, max_length: 100 },
      { name: 'source_name', data_type: DataType.VarChar, max_length: 256 },
      { name: 'chapter', data_type: DataType.VarChar, max_length: 256 },
      { name: 'page', data_type: DataType.Int64 },
      { name: 'created_at', data_type: DataType.Int64 },
      ...(v3
        ? [
            { name: 'grade', data_type: DataType.VarChar, max_length: 32 },
            { name: 'authority_tier', data_type: DataType.Int64 },
            { name: 'doc_version', data_type: DataType.Int64 },
            { name: 'role', data_type: DataType.VarChar, max_length: 16 },
            { name: 'governance_status', data_type: DataType.VarChar, max_length: 16 },
            { name: 'conflict_group', data_type: DataType.VarChar, max_length: 100 },
            { name: 'start_ms', data_type: DataType.Int64 },
            { name: 'end_ms', data_type: DataType.Int64 },
          ]
        : []),
    ];
    const functions = [
      {
        name: 'bm25',
        type: 'BM25',
        input_field_names: [v2 ? 'text_plain' : 'text'],
        output_field_names: ['sparse_vector'],
        params: {},
      },
    ];
    await c.createCollection({
      collection_name: collection,
      schema: schema as never,
      functions: functions as never,
      index_params: [
        {
          field_name: 'dense_vector',
          index_type: 'HNSW',
          metric_type: MetricType.COSINE,
          params: { M: 16, efConstruction: 200 },
        },
        {
          field_name: 'sparse_vector',
          index_type: 'SPARSE_INVERTED_INDEX',
          metric_type: 'BM25',
        },
      ],
    });
    await c.loadCollection({ collection_name: collection });
  })().catch((e) => {
    ensured.delete(collection);
    throw e;
  });
  ensured.set(collection, promise);
  return promise;
}

export interface ChunkVector {
  chunk_id: string;
  text: string;
  text_plain: string;
  dense: number[];
  subject: string;
  source_id: string;
  source_name: string;
  chapter: string;
  page: number;
  created_at: number;
  grade?: string;
  authority_tier?: number;
  doc_version?: number;
  role?: string;
  governance_status?: string;
  conflict_group?: string;
  start_ms?: number;
  end_ms?: number;
}

/**
 * 写入切片向量并 flush，保证后续检索可见。
 * @param rows 切片向量。
 * @param learnerId 学习者 ID。
 */
export async function insertVectors(rows: ChunkVector[], learnerId = currentLearnerId()): Promise<void> {
  if (rows.length === 0) return;
  await ensureCollection(learnerId);
  const v2 = collectionVersion() === 'v2';
  const v3 = collectionVersion() === 'v3';
  await milvus().insert({
    collection_name: collectionFor(learnerId),
    data: rows.map((r) => ({
      chunk_id: r.chunk_id,
      text: r.text,
      ...((v2 || v3) ? { text_plain: r.text_plain } : {}),
      dense_vector: r.dense,
      subject: r.subject,
      source_id: r.source_id,
      source_name: r.source_name,
      chapter: r.chapter,
      page: r.page,
      created_at: r.created_at,
      ...(v3
        ? {
            grade: r.grade ?? '',
            authority_tier: r.authority_tier ?? 3,
            doc_version: r.doc_version ?? 1,
            role: r.role ?? 'content',
            governance_status: r.governance_status ?? 'published',
            conflict_group: r.conflict_group ?? '',
            start_ms: r.start_ms ?? 0,
            end_ms: r.end_ms ?? 0,
          }
        : {}),
    })) as never,
  });
  await milvus().flush({ collection_names: [collectionFor(learnerId)] });
}

/**
 * 删除某文档来源的全部向量。
 * @param sourceId 文档 ID。
 * @param learnerId 学习者 ID。
 */
export async function deleteBySource(sourceId: string, learnerId = currentLearnerId()): Promise<void> {
  await ensureCollection(learnerId);
  await milvus().delete({
    collection_name: collectionFor(learnerId),
    filter: `source_id == "${sourceId.replace(/"/g, '')}"`,
  });
}

export interface SearchHit {
  chunk_id: string;
  text: string;
  textPlain: string;
  subject: string;
  source_id: string;
  source_name: string;
  chapter: string;
  page: number;
  score: number;
  authorityTier?: number;
  docVersion?: number;
  role?: string;
  createdAt?: number;
  governanceStatus?: string;
  conflictGroup?: string;
  conflictStatus?: 'open' | 'resolved';
}

export interface RecallOptions {
  includeAnswers?: boolean;
  grade?: string;
}

/**
 * 执行 Dense 与 BM25 双路检索，并由 Milvus 使用 RRF 融合。
 * @param query 原始查询文本。
 * @param dense 查询向量。
 * @param limit 召回条数。
 * @param subject 可选学科过滤。
 * @param learnerId 学习者 ID。
 * @returns 融合后的候选片段。
 */
export async function hybridRecall(
  query: string,
  dense: number[],
  limit = 50,
  subject?: string,
  learnerId = currentLearnerId(),
  opts: RecallOptions = {},
): Promise<SearchHit[]> {
  try {
    await ensureCollection(learnerId);
    const v3 = collectionVersion() === 'v3';
    const parts: string[] = [];
    if (subject) parts.push(`subject == "${subject.replace(/"/g, '')}"`);
    if (v3) {
      parts.push('governance_status == "published"');
      if (!opts.includeAnswers) parts.push('role != "answer"');
      if (opts.grade) parts.push(`grade == "${opts.grade.replace(/"/g, '')}"`);
    }
    const expr = parts.length > 0 ? parts.join(' && ') : undefined;
    const res = await milvus().search({
      collection_name: collectionFor(learnerId),
      data: [
        {
          anns_field: 'dense_vector',
          data: [dense],
          limit,
          params: { ef: 64 },
          ...(expr ? { expr } : {}),
        },
        {
          anns_field: 'sparse_vector',
          data: [query as any],
          limit,
          params: {},
          ...(expr ? { expr } : {}),
        },
      ],
      rerank: { strategy: 'rrf', params: { k: 60 } },
      limit,
      timeout: MILVUS_TIMEOUT_MS,
      output_fields: [
        'chunk_id',
        'text',
        ...(collectionVersion() === 'v2' || v3 ? ['text_plain'] : []),
        'subject',
        'source_id',
        'source_name',
        'chapter',
        'page',
        'created_at',
        ...(v3 ? ['authority_tier', 'doc_version', 'role', 'governance_status', 'conflict_group'] : []),
      ],
    });

    const results = res.results ?? [];
    return (results as unknown as Record<string, unknown>[]).map((row) => ({
      chunk_id: String(row.chunk_id ?? ''),
      text: String(row.text ?? ''),
      textPlain: String(row.text_plain ?? ''),
      subject: String(row.subject ?? ''),
      source_id: String(row.source_id ?? ''),
      source_name: String(row.source_name ?? ''),
      chapter: String(row.chapter ?? ''),
      page: Number(row.page ?? 0),
      score: Number(row.score ?? 0),
      authorityTier: Number(row.authority_tier ?? 3),
      docVersion: Number(row.doc_version ?? 1),
      role: String(row.role ?? 'content'),
      createdAt: Number(row.created_at ?? 0),
      governanceStatus: String(row.governance_status ?? 'published'),
      conflictGroup: String(row.conflict_group ?? ''),
    }));
  } catch (error) {
    if (error instanceof RagCallError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new RagCallError('MILVUS_UNAVAILABLE', `向量检索不可用：${message}`, true);
  }
}