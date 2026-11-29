/**
 * RAG 治理 API 客户端：概览、文档发布/废弃、冲突裁决、质量事件与版本链。
 */

import { http } from './http';

export interface GovernanceSummary {
  learner_id: string;
  documents: {
    total: number;
    by_status: Record<string, number>;
    avg_quality_score: number | null;
    scored: number;
  };
  conflicts: { open: number };
}

export interface GovernanceDocument {
  document_id: string;
  filename: string;
  subject: string | null;
  edition: string | null;
  version: number;
  authority_tier: number;
  quality_score: number | null;
  governance_status: string;
  chunk_count: number;
  supersedes: string | null;
  created_at: number;
}

export interface GovernanceConflict {
  conflict_id: string;
  type: string;
  severity: string;
  scope_key: string | null;
  document_a: string;
  document_b: string;
  chunk_a: string;
  chunk_b: string;
  evidence_a: string | null;
  evidence_b: string | null;
  status: string;
  preferred_chunk_id: string | null;
  created_at: number;
}

export interface QualityEvent {
  event_id: string;
  document_id: string;
  filename: string | null;
  chunk_id: string | null;
  stage: string;
  metric: string;
  value: number | null;
  threshold: number | null;
  action: string;
  detail: string | null;
  created_at: number;
}

export interface VersionItem {
  document_id: string;
  filename: string;
  version: number;
  governance_status: string;
  quality_score: number | null;
  supersedes: string | null;
  created_at: number;
}

export async function fetchGovernanceSummary(): Promise<GovernanceSummary> {
  const { data } = await http.get<GovernanceSummary>('/api/governance/summary');
  return data;
}

export async function listGovernanceDocuments(status?: string): Promise<GovernanceDocument[]> {
  const { data } = await http.get<{ documents: GovernanceDocument[] }>('/api/governance/documents', {
    params: status ? { status } : undefined,
  });
  return data.documents;
}

export async function publishGovernanceDocument(id: string, force = false): Promise<void> {
  await http.post(`/api/governance/documents/${encodeURIComponent(id)}/publish`, { force });
}

export async function deprecateGovernanceDocument(id: string): Promise<void> {
  await http.post(`/api/governance/documents/${encodeURIComponent(id)}/deprecate`);
}

export async function rescanGovernanceDocument(id: string): Promise<void> {
  await http.post(`/api/governance/documents/${encodeURIComponent(id)}/rescan`);
}

export async function listGovernanceConflicts(status = 'open'): Promise<GovernanceConflict[]> {
  const { data } = await http.get<{ conflicts: GovernanceConflict[] }>('/api/governance/conflicts', {
    params: { status },
  });
  return data.conflicts;
}

export async function resolveGovernanceConflict(
  id: string,
  input: { resolution: string; preferred_chunk_id?: string },
): Promise<void> {
  await http.post(`/api/governance/conflicts/${encodeURIComponent(id)}/resolve`, input);
}

export async function listQualityEvents(documentId?: string): Promise<QualityEvent[]> {
  const { data } = await http.get<{ events: QualityEvent[] }>('/api/governance/quality-events', {
    params: documentId ? { document_id: documentId } : undefined,
  });
  return data.events;
}

export async function fetchVersionChain(id: string): Promise<VersionItem[]> {
  const { data } = await http.get<{ versions: VersionItem[] }>(`/api/governance/versions/${encodeURIComponent(id)}`);
  return data.versions;
}
