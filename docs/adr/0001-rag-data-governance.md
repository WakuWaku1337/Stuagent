# ADR 0001：RAG 数据治理以 chunk 为最小单位

- 状态：已接受
- 日期：2026-11-27
- 修订：2026-11-29（补充质量事件展示与文件名推断边界）
- 背景：知识库已有文件级 sha256 去重，但缺少清洗、质量门、chunk 去重、冲突记录、版本与发布状态；上传后直接建向量，低质量 OCR 和过期版本会进入回答。

## 决策

1. **治理最小单位是 chunk，不是文档**。质量评分、去重、冲突、检索过滤都落到 chunk 或 chunk 元数据；低质量文档可以整体不发布，但单条坏切片不会拖着整份文档一起丢弃。
2. **默认只检索已发布内容**。`documents.governance_status='published'` 且 `chunks.governance_status='active'` 才建向量；`role='answer'` 默认排除，问答案/解析时显式放开。
3. **冲突不合并、不删除**。冲突双方原文和 chunk_id 都保留在 `conflicts`，由管理员裁决 status/preferred_chunk_id；检索层用 `conflict_group` 保留标记。
4. **版本用一条 documents 行表示一个版本**，`supersedes` 串链；发布新版本时自动废弃旧版本并删除旧向量，不新建 `doc_versions` 表。
5. **SQLite 存治理事实，Milvus 存检索快照**。质量事件、冲突、治理审计、来源规则、术语别名在 SQLite；Milvus v3 只冗余检索必须的 `grade/authority_tier/doc_version/role/governance_status/conflict_group/start_ms/end_ms`。
6. **先做保守清洗与可回滚开关**。清洗只做表示层归一化，公式片段保护；质量门、冲突检测都可通过 `GOVERNANCE_*` 环境变量关闭，检索可回退 `RAG_COLLECTION_VERSION=v2`。

## 后果

- 好处：坏 OCR、重复切片、过期教材和冲突答案不会静默进入回答；问题可定位到 chunk 和来源版本；回滚成本低。
- 代价：多了一套治理表和后台任务；冲突检测依赖 LLM，需人工抽检；Milvus v3 需要重建向量；上传接口新增 `edition/version/supersedes` 等可选字段。
- 暂不做：全库两两冲突扫描、自动改写原文、跨租户共享知识库、冲突感知回答的前端高亮。

## 补充决策（2026-11-29）

7. **质量事件是审计事实，展示层才做中文化**。`quality_events` 继续保存稳定的英文枚举、原始值和时间；治理台关联 `documents.filename`、把阶段/指标/动作映射为中文，并对数值做最多两位小数的显示格式化，不改变 API 契约。
8. **缺省元数据只做保守推断，不等于权威认证**。上传/重解析仅在 `edition` 为空、`authority_tier` 仍为默认 3 时，从文件名与来源路径识别教材版本和官方来源等级；用户显式填写优先，无法识别保留 3。推断结果可审计、可手工修正，不替代人工复核。

## 相关实现

- `server/src/documents/clean.ts`、`quality.ts`、`dedupe.ts`、`persist.ts`、`service.ts`
- `server/src/governance/conflicts.ts`
- `server/src/routes/governance.ts`
- `server/src/rag/milvus.ts`、`rag/service.ts`
- `web/src/views/GovernanceView.vue`
- `server/scripts/migrate-governance.ts`、`check-governance.ts`
