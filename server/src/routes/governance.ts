/**
 * RAG 治理管理端路由：待复核/隔离列表、质量事件、冲突裁决、发布与废弃。
 *
 * 仅管理员可用；所有写操作都记录 governance_events。
 */

import { Hono, type Context } from 'hono';
import {
  db,
  getDocument,
  insertGovernanceEvent,
  listDocuments,
  listDocumentsByGovernance,
  updateDocument,
} from '../store.ts';
import { currentLearnerId } from '../learning/context.ts';
import { currentUser, requireAdmin } from '../auth/middleware.ts';
import { GOVERNANCE_QUALITY_PUBLISH, governanceQualityGateEnabled } from '../config.ts';
import { detectDocumentConflicts, listConflicts, resolveConflict } from '../governance/conflicts.ts';
import { indexDocument } from '../rag/service.ts';
import { deleteBySource } from '../rag/milvus.ts';
import { invalidateRagCache } from '../rag/cache.ts';
import { invalidateAnswerCache } from '../chat/answer-cache.ts';
import { enqueue } from '../tasks/queue.ts';

const governance = new Hono();
governance.use('*', requireAdmin);

function error(c: Context, message: string, status = 400, code = 'GOVERNANCE_ERROR') {
  return c.json({ code, message }, status as 400);
}

function actor(c: Context): string {
  return currentUser(c)?.user_id ?? 'admin';
}

// 概览：各治理状态数量、平均质量分、开放冲突数。
governance.get('/summary', (c) => {
  const learnerId = currentLearnerId();
  const statusRows = db
    .prepare('SELECT governance_status, COUNT(*) AS count FROM documents WHERE learner_id = ? GROUP BY governance_status')
    .all(learnerId) as unknown as { governance_status: string; count: number }[];
  const quality = db
    .prepare('SELECT AVG(quality_score) AS avg_score, COUNT(*) AS scored FROM documents WHERE learner_id = ? AND quality_score IS NOT NULL')
    .get(learnerId) as unknown as { avg_score: number | null; scored: number };
  const conflicts = db
    .prepare("SELECT COUNT(*) AS open FROM conflicts WHERE learner_id = ? AND status = 'open'")
    .get(learnerId) as unknown as { open: number };
  const status = Object.fromEntries(statusRows.map((row) => [row.governance_status, row.count]));
  return c.json({
    learner_id: learnerId,
    documents: {
      total: statusRows.reduce((sum, row) => sum + row.count, 0),
      by_status: status,
      avg_quality_score: quality.avg_score === null ? null : Math.round(quality.avg_score * 10) / 10,
      scored: quality.scored,
    },
    conflicts: { open: conflicts.open },
  });
});

// 文档列表：默认全部，可用 status 过滤；只暴露治理需要的字段。
governance.get('/documents', (c) => {
  const status = c.req.query('status');
  const learnerId = currentLearnerId();
  const docs = status ? listDocumentsByGovernance(status, learnerId) : listDocuments(learnerId);
  return c.json({
    documents: docs.map((doc) => ({
      document_id: doc.document_id,
      filename: doc.filename,
      subject: doc.subject,
      edition: doc.edition,
      version: doc.version ?? 1,
      authority_tier: doc.authority_tier ?? 3,
      quality_score: doc.quality_score ?? null,
      governance_status: doc.governance_status ?? 'published',
      chunk_count: doc.chunk_count,
      supersedes: doc.supersedes ?? null,
      created_at: doc.created_at,
    })),
  });
});

// 发布：质量分达标且无未决高危冲突；force 可人工覆盖。
governance.post('/documents/:id/publish', async (c) => {
  const id = c.req.param('id');
  const doc = getDocument(id);
  if (!doc) return error(c, '文档不存在', 404, 'DOCUMENT_NOT_FOUND');
  const body = await c.req.json<{ force?: boolean }>().catch(() => ({}) as { force?: boolean });
  const force = body.force === true;

  if (governanceQualityGateEnabled() && !force && (doc.quality_score ?? 0) < GOVERNANCE_QUALITY_PUBLISH) {
    return error(c, `质量分 ${doc.quality_score ?? 0} 低于发布线 ${GOVERNANCE_QUALITY_PUBLISH}，可 force 覆盖`, 409, 'QUALITY_BELOW_PUBLISH');
  }
  const openHigh = db
    .prepare(
      `SELECT COUNT(*) AS count FROM conflicts
       WHERE learner_id = ? AND status = 'open' AND severity = 'high'
         AND (document_a = ? OR document_b = ?)`,
    )
    .get(doc.learner_id, id, id) as unknown as { count: number };
  if (!force && openHigh.count > 0) {
    return error(c, `还有 ${openHigh.count} 条未决高危冲突，先裁决或 force 覆盖`, 409, 'HIGH_CONFLICT_OPEN');
  }

  updateDocument(id, { governance_status: 'published', status: 'parsed' });
  if (doc.supersedes) {
    const old = getDocument(doc.supersedes);
    if (old) {
      updateDocument(old.document_id, { governance_status: 'deprecated', status: 'parsed' });
      await deleteBySource(old.document_id, old.learner_id).catch(() => {});
      insertGovernanceEvent({
        learner_id: old.learner_id,
        document_id: old.document_id,
        action: 'superseded',
        actor: actor(c),
        detail: JSON.stringify({ superseded_by: id }),
      });
    }
  }
  insertGovernanceEvent({
    learner_id: doc.learner_id,
    document_id: id,
    action: force ? 'publish_forced' : 'publish',
    actor: actor(c),
    detail: JSON.stringify({ quality_score: doc.quality_score ?? null, version: doc.version ?? 1 }),
  });
  let indexed = true;
  try {
    await indexDocument(id);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message !== '没有可灌库的切片') {
      return error(c, `已发布但建向量失败：${message}`, 502, 'INDEX_FAILED');
    }
    // 去重后全部切片都有 canonical，属于正常情况：文档已发布，只是没有新增向量。
    indexed = false;
    insertGovernanceEvent({
      learner_id: doc.learner_id,
      document_id: id,
      action: 'publish_no_vector',
      actor: actor(c),
      detail: message,
    });
  }
  invalidateRagCache(doc.learner_id);
  invalidateAnswerCache(doc.learner_id);
  enqueue('governance', { document_id: id });
  return c.json({ document_id: id, governance_status: 'published', indexed });
});

// 废弃：保留原文与历史，删除向量，后续检索不再命中。
governance.post('/documents/:id/deprecate', async (c) => {
  const id = c.req.param('id');
  const doc = getDocument(id);
  if (!doc) return error(c, '文档不存在', 404, 'DOCUMENT_NOT_FOUND');
  updateDocument(id, { governance_status: 'deprecated', status: 'parsed' });
  await deleteBySource(id, doc.learner_id).catch(() => {});
  insertGovernanceEvent({
    learner_id: doc.learner_id,
    document_id: id,
    action: 'deprecate',
    actor: actor(c),
    detail: null,
  });
  invalidateRagCache(doc.learner_id);
  invalidateAnswerCache(doc.learner_id);
  return c.json({ document_id: id, governance_status: 'deprecated' });
});

// 重新跑冲突检测；异步入队，避免请求长时间阻塞。
governance.post('/documents/:id/rescan', (c) => {
  const id = c.req.param('id');
  const doc = getDocument(id);
  if (!doc) return error(c, '文档不存在', 404, 'DOCUMENT_NOT_FOUND');
  const task = enqueue('governance', { document_id: id });
  return c.json({ document_id: id, task_id: task.task_id, status: 'queued' }, 202);
});

// 冲突列表与裁决。
governance.get('/conflicts', (c) => {
  const status = c.req.query('status') ?? 'open';
  const conflicts = listConflicts(status);
  return c.json({
    conflicts: conflicts.map((item) => ({
      conflict_id: item.conflict_id,
      type: item.conflict_type,
      severity: item.severity,
      scope_key: item.scope_key,
      document_a: item.document_a,
      document_b: item.document_b,
      chunk_a: item.chunk_a,
      chunk_b: item.chunk_b,
      evidence_a: item.evidence_a,
      evidence_b: item.evidence_b,
      status: item.status,
      preferred_chunk_id: item.preferred_chunk_id,
      created_at: item.created_at,
    })),
  });
});

governance.post('/conflicts/:id/resolve', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ resolution?: string; preferred_chunk_id?: string }>().catch(() => ({}) as Record<string, string>);
  const resolution = body.resolution?.trim();
  if (!resolution || resolution.length < 5) return error(c, '裁决说明至少 5 个字', 422, 'RESOLUTION_REQUIRED');
  const updated = resolveConflict(id, {
    resolution,
    preferred_chunk_id: body.preferred_chunk_id ?? null,
    resolved_by: actor(c),
  });
  if (!updated) return error(c, '冲突不存在', 404, 'CONFLICT_NOT_FOUND');
  invalidateRagCache(updated.learner_id);
  invalidateAnswerCache(updated.learner_id);
  return c.json({
    conflict_id: updated.conflict_id,
    status: updated.status,
    preferred_chunk_id: updated.preferred_chunk_id,
  });
});

// 质量事件：最近 100 条，按时间倒序。
governance.get('/quality-events', (c) => {
  const documentId = c.req.query('document_id');
  const select = `SELECT q.*, d.filename AS filename
    FROM quality_events q
    LEFT JOIN documents d ON d.document_id = q.document_id AND d.learner_id = q.learner_id`;
  const rows = documentId
    ? db
        .prepare(`${select} WHERE q.learner_id = ? AND q.document_id = ? ORDER BY q.created_at DESC LIMIT 100`)
        .all(currentLearnerId(), documentId)
    : db
        .prepare(`${select} WHERE q.learner_id = ? ORDER BY q.created_at DESC LIMIT 100`)
        .all(currentLearnerId());
  return c.json({ events: rows });
});

// 版本链：沿 supersedes 向前回溯，再向后找被替代版本。
governance.get('/versions/:id', (c) => {
  const doc = getDocument(c.req.param('id'));
  if (!doc) return error(c, '文档不存在', 404, 'DOCUMENT_NOT_FOUND');
  const chain = new Map<string, typeof doc>();
  chain.set(doc.document_id, doc);
  let cursor = doc;
  while (cursor.supersedes) {
    const prev = getDocument(cursor.supersedes);
    if (!prev || chain.has(prev.document_id)) break;
    chain.set(prev.document_id, prev);
    cursor = prev;
  }
  cursor = doc;
  for (;;) {
    const next = db
      .prepare('SELECT * FROM documents WHERE learner_id = ? AND supersedes = ? ORDER BY version ASC LIMIT 1')
      .get(doc.learner_id, cursor.document_id) as unknown as typeof doc | undefined;
    if (!next || chain.has(next.document_id)) break;
    chain.set(next.document_id, next);
    cursor = next;
  }
  return c.json({
    document_id: doc.document_id,
    content_hash: doc.content_hash ?? null,
    versions: [...chain.values()]
      .sort((a, b) => (a.version ?? 1) - (b.version ?? 1) || a.created_at - b.created_at)
      .map((item) => ({
        document_id: item.document_id,
        filename: item.filename,
        version: item.version ?? 1,
        governance_status: item.governance_status ?? 'published',
        quality_score: item.quality_score ?? null,
        supersedes: item.supersedes ?? null,
        created_at: item.created_at,
      })),
  });
});

// 手动触发一次同步检测，供脚本/调试使用；生产默认走 /rescan 队列。
governance.post('/documents/:id/scan-now', async (c) => {
  const id = c.req.param('id');
  try {
    const result = await detectDocumentConflicts(id);
    return c.json({ document_id: id, ...result });
  } catch (e) {
    return error(c, e instanceof Error ? e.message : String(e), 502, 'CONFLICT_SCAN_FAILED');
  }
});

export default governance;
