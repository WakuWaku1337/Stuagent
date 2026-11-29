/**
 * SQLite 数据层：初始化全部表结构，并提供文档、OCR、对话、学习、任务等数据访问函数。
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { currentLearnerId } from './learning/context.ts';

const dataDir = process.env.EDU_DATA_DIR?.trim()
  ? resolve(process.env.EDU_DATA_DIR)
  : resolve(fileURLToPath(new URL('.', import.meta.url)), '../data');
mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(resolve(dataDir, 'edu.db'));
// 单进程内仍有后台任务与请求并发写；给 SQLite 一个明确的等待窗口
db.exec('PRAGMA busy_timeout = 5000;');

// 基础表统一使用 IF NOT EXISTS；旧库缺失字段与索引在下方通过轻量迁移补齐。
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS documents (
    document_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL DEFAULT 'default',
    filename TEXT NOT NULL,
    file_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    subject TEXT,
    tags TEXT,
    source_path TEXT,
    status TEXT NOT NULL,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chunks (
    chunk_id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    text TEXT NOT NULL,
    text_plain TEXT NOT NULL DEFAULT '',
    chapter TEXT,
    page INTEGER,
    char_count INTEGER NOT NULL,
    indexed INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (document_id) REFERENCES documents(document_id)
  );
  CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(document_id);

  CREATE TABLE IF NOT EXISTS learners (
    learner_id TEXT PRIMARY KEY,
    name TEXT,
    grade TEXT,
    subjects TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memories (
    memory_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    type TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_memories_learner ON memories(learner_id);

  CREATE TABLE IF NOT EXISTS questions (
    question_id TEXT PRIMARY KEY,
    bank_id TEXT NOT NULL,
    learner_id TEXT NOT NULL DEFAULT 'default',
    subject TEXT,
    knowledge_point TEXT NOT NULL,
    difficulty TEXT NOT NULL,
    content TEXT NOT NULL,
    options TEXT NOT NULL,
    answer TEXT NOT NULL,
    explanation TEXT,
    source TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_questions_bank ON questions(bank_id);

  CREATE TABLE IF NOT EXISTS wrong_records (
    record_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    question_snapshot TEXT NOT NULL,
    student_answer TEXT,
    reason TEXT,
    review_count INTEGER NOT NULL DEFAULT 0,
    ease REAL NOT NULL DEFAULT 2.5,
    interval_days INTEGER NOT NULL DEFAULT 0,
    next_review INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    last_review INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_wrong_due ON wrong_records(learner_id, next_review);

  CREATE TABLE IF NOT EXISTS mastery (
    learner_id TEXT NOT NULL,
    knowledge_point TEXT NOT NULL,
    probability REAL NOT NULL,
    correct_count INTEGER NOT NULL DEFAULT 0,
    wrong_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (learner_id, knowledge_point)
  );

  CREATE TABLE IF NOT EXISTS quiz_sessions (
    session_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT,
    subject TEXT,
    total INTEGER NOT NULL DEFAULT 0,
    score REAL,
    duration_min INTEGER,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    question_ids TEXT
  );

  CREATE TABLE IF NOT EXISTS quiz_answers (
    answer_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    student_answer TEXT,
    is_correct INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_answers_session ON quiz_answers(session_id);

  CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL DEFAULT 'default',
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    payload TEXT NOT NULL,
    result TEXT,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, created_at);

  CREATE TABLE IF NOT EXISTS exam_papers (
    exam_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL DEFAULT 'default',
    name TEXT NOT NULL,
    subject TEXT,
    exam_date TEXT,
    total_score REAL,
    my_score REAL,
    duration INTEGER,
    source TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS exam_questions (
    exam_question_id TEXT PRIMARY KEY,
    exam_id TEXT NOT NULL,
    question_no INTEGER NOT NULL,
    question_type TEXT,
    full_score REAL,
    got_score REAL,
    is_correct INTEGER,
    student_answer TEXT,
    correct_answer TEXT,
    error_reason TEXT,
    knowledge_point TEXT,
    content TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_exam_questions ON exam_questions(exam_id);

  CREATE TABLE IF NOT EXISTS exam_reviews (
    review_id TEXT PRIMARY KEY,
    exam_id TEXT NOT NULL,
    summary TEXT,
    loss_analysis TEXT,
    suggestions TEXT,
    report TEXT,
    generated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS courseware (
    courseware_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL DEFAULT 'default',
    title TEXT NOT NULL,
    topic TEXT NOT NULL,
    subject TEXT,
    html TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS model_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    base_url TEXT NOT NULL,
    reasoning TEXT NOT NULL DEFAULT 'medium',
    temperature REAL NOT NULL DEFAULT 0.5,
    top_p REAL NOT NULL DEFAULT 0.95,
    max_tokens INTEGER NOT NULL DEFAULT 8192,
    context_length INTEGER NOT NULL DEFAULT 131072,
    scenario_params TEXT NOT NULL DEFAULT '{}',
    monthly_budget REAL NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  -- 每个账号一行的模型配置；__system__ 是平台兜底账号，普通用户看不到也改不到。
  CREATE TABLE IF NOT EXISTS account_model_settings (
    user_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    base_url TEXT NOT NULL,
    reasoning TEXT NOT NULL DEFAULT 'medium',
    temperature REAL NOT NULL DEFAULT 0.5,
    top_p REAL NOT NULL DEFAULT 0.95,
    max_tokens INTEGER NOT NULL DEFAULT 8192,
    context_length INTEGER NOT NULL DEFAULT 131072,
    scenario_params TEXT NOT NULL DEFAULT '{}',
    monthly_budget REAL NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS provider_keys (
    key_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    encrypted_key TEXT NOT NULL,
    hint TEXT NOT NULL,
    fail_count INTEGER NOT NULL DEFAULT 0,
    cooldown_until INTEGER,
    last_error TEXT,
    last_used_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_provider_keys ON provider_keys(provider);

  CREATE TABLE IF NOT EXISTS usage_records (
    usage_id TEXT PRIMARY KEY,
    learner_id TEXT,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    scenario TEXT NOT NULL,
    subject TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    success INTEGER NOT NULL DEFAULT 1,
    error TEXT,
    key_id TEXT,
    trace_id TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_records(created_at);
  CREATE INDEX IF NOT EXISTS idx_usage_scenario ON usage_records(scenario, created_at);

  CREATE TABLE IF NOT EXISTS conversations (
    conversation_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    title TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    title_auto INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_conversations_learner ON conversations(learner_id, updated_at);

  CREATE TABLE IF NOT EXISTS messages (
    message_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    msg_type TEXT NOT NULL DEFAULT 'text',
    content TEXT NOT NULL,
    attachments TEXT,
    agent TEXT,
    citations TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations(conversation_id)
  );
  CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);

  CREATE TABLE IF NOT EXISTS media (
    media_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL DEFAULT 'default',
    filename TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_media_hash ON media(hash);

  CREATE TABLE IF NOT EXISTS storage_cleanups (
    cleanup_id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    media_removed INTEGER NOT NULL DEFAULT 0,
    files_removed INTEGER NOT NULL DEFAULT 0,
    bytes_freed INTEGER NOT NULL DEFAULT 0,
    detail TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_storage_cleanups_created ON storage_cleanups(created_at);

  CREATE TABLE IF NOT EXISTS learning_plans (
    plan_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    goal TEXT NOT NULL,
    subjects TEXT,
    start_date TEXT NOT NULL,
    days INTEGER NOT NULL,
    daily_minutes INTEGER NOT NULL,
    status TEXT NOT NULL,
    progress REAL NOT NULL DEFAULT 0,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_learning_plans_learner ON learning_plans(learner_id, status, updated_at);

  CREATE TABLE IF NOT EXISTS focus_sessions (
    session_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    controller_id TEXT,
    plan_id TEXT,
    task_id TEXT,
    task_title TEXT,
    subject TEXT,
    phase TEXT NOT NULL CHECK (phase IN ('focus', 'short_break', 'long_break')),
    round_no INTEGER NOT NULL DEFAULT 1,
    planned_seconds INTEGER NOT NULL,
    elapsed_seconds INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    ends_at INTEGER,
    paused_at INTEGER,
    status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'abandoned')),
    completed_at INTEGER,
    local_date TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_focus_learner_date ON focus_sessions(learner_id, local_date);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_focus_active
    ON focus_sessions(learner_id)
    WHERE status IN ('running', 'paused');

  CREATE TABLE IF NOT EXISTS focus_settings (
    learner_id TEXT PRIMARY KEY,
    focus_minutes INTEGER NOT NULL DEFAULT 25,
    short_break_minutes INTEGER NOT NULL DEFAULT 5,
    long_break_minutes INTEGER NOT NULL DEFAULT 15,
    rounds_before_long INTEGER NOT NULL DEFAULT 4,
    auto_start_break INTEGER NOT NULL DEFAULT 1,
    auto_start_next INTEGER NOT NULL DEFAULT 0,
    sound_enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS daily_practices (
    date TEXT NOT NULL,
    learner_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    total INTEGER NOT NULL,
    status TEXT NOT NULL,
    score REAL,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    PRIMARY KEY (learner_id, date)
  );
  CREATE INDEX IF NOT EXISTS idx_daily_practices_learner ON daily_practices(learner_id, date);

  CREATE TABLE IF NOT EXISTS mcp_servers (
    server_id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    transport TEXT NOT NULL,
    command TEXT,
    args TEXT,
    url TEXT,
    secrets TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    exposure TEXT NOT NULL DEFAULT 'direct',
    status TEXT NOT NULL DEFAULT 'unknown',
    last_error TEXT,
    tools TEXT,
    enabled_tools TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mcp_tool_confirmations (
    server_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    side_effect INTEGER NOT NULL DEFAULT 1,
    confirmed_at INTEGER,
    PRIMARY KEY (server_id, tool_name)
  );

  CREATE TABLE IF NOT EXISTS visualizations (
    visualization_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL DEFAULT 'default',
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    spec TEXT NOT NULL,
    source TEXT,
    created_at INTEGER NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    input_text TEXT
  );

  CREATE TABLE IF NOT EXISTS ocr_jobs (
    document_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL DEFAULT 'default',
    engine TEXT NOT NULL,
    status TEXT NOT NULL,
    total_pages INTEGER NOT NULL DEFAULT 0,
    done_pages INTEGER NOT NULL DEFAULT 0,
    low_confidence INTEGER NOT NULL DEFAULT 0,
    failed_pages INTEGER NOT NULL DEFAULT 0,
    current_page INTEGER,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ocr_pages (
    document_id TEXT NOT NULL,
    page INTEGER NOT NULL,
    status TEXT NOT NULL,
    engine TEXT,
    markdown TEXT NOT NULL DEFAULT '',
    confidence REAL NOT NULL DEFAULT 0,
    image_file TEXT,
    width INTEGER,
    height INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (document_id, page)
  );
  CREATE INDEX IF NOT EXISTS idx_ocr_pages_status ON ocr_pages(document_id, status);

  CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    username_norm TEXT NOT NULL UNIQUE,
    phone TEXT,
    email TEXT,
    display_name TEXT,
    role TEXT NOT NULL DEFAULT 'user',
    status TEXT NOT NULL DEFAULT 'active',
    password_hash TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER,
    last_login_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);

  CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    absolute_expires_at INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT,
    revoked_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, expires_at);

  CREATE TABLE IF NOT EXISTS auth_events (
    event_id TEXT PRIMARY KEY,
    user_id TEXT,
    type TEXT NOT NULL,
    ip TEXT,
    user_agent TEXT,
    result TEXT NOT NULL,
    detail TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_auth_events_created ON auth_events(created_at);

  CREATE TABLE IF NOT EXISTS embedding_cache (
    cache_key TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    vector TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_embedding_cache_created ON embedding_cache(created_at);

  CREATE TABLE IF NOT EXISTS answer_cache (
    cache_key TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    answer TEXT NOT NULL,
    citations TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_answer_cache_learner ON answer_cache(learner_id, created_at);
`);

const sessionCols = db.prepare('PRAGMA table_info(quiz_sessions)').all() as unknown as { name: string }[];
if (!sessionCols.some((c) => c.name === 'question_ids')) {
  db.exec('ALTER TABLE quiz_sessions ADD COLUMN question_ids TEXT');
}

const documentCols = db.prepare('PRAGMA table_info(documents)').all() as unknown as { name: string }[];
if (!documentCols.some((c) => c.name === 'source_path')) {
  db.exec('ALTER TABLE documents ADD COLUMN source_path TEXT');
}

const messageCols = db.prepare('PRAGMA table_info(messages)').all() as unknown as { name: string }[];
if (!messageCols.some((c) => c.name === 'visualization_id')) {
  db.exec('ALTER TABLE messages ADD COLUMN visualization_id TEXT');
}

function hasColumn(table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
  return cols.some((c) => c.name === column);
}

if (!hasColumn('chunks', 'text_plain')) {
  db.exec("ALTER TABLE chunks ADD COLUMN text_plain TEXT NOT NULL DEFAULT ''");
}

if (!hasColumn('usage_records', 'trace_id')) {
  db.exec('ALTER TABLE usage_records ADD COLUMN trace_id TEXT');
}

if (!hasColumn('visualizations', 'schema_version')) {
  db.exec('ALTER TABLE visualizations ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1');
}
if (!hasColumn('visualizations', 'input_text')) {
  db.exec('ALTER TABLE visualizations ADD COLUMN input_text TEXT');
}

// 用户自带模型：Key 归属到账号，密文带版本号；旧数据默认归平台账号。
if (!hasColumn('provider_keys', 'user_id')) {
  db.exec("ALTER TABLE provider_keys ADD COLUMN user_id TEXT NOT NULL DEFAULT '__system__'");
}
if (!hasColumn('provider_keys', 'crypto_version')) {
  db.exec('ALTER TABLE provider_keys ADD COLUMN crypto_version INTEGER NOT NULL DEFAULT 1');
}
if (!hasColumn('provider_keys', 'updated_at')) {
  db.exec('ALTER TABLE provider_keys ADD COLUMN updated_at INTEGER');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_provider_keys_owner ON provider_keys(user_id, provider)');

// C01：SSE 断线重发幂等，按账号 + 客户端请求号去重。
db.exec(`
  CREATE TABLE IF NOT EXISTS chat_idempotency (
    learner_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    status TEXT NOT NULL,
    response_json TEXT,
    conversation_id TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (learner_id, request_id)
  );
`);

// 多用户迁移：旧库补 learner_id 并把历史 hash 改为“账号:内容哈希”，避免跨账号误判重复。
for (const table of ['documents', 'questions', 'exam_papers', 'courseware', 'media', 'visualizations', 'tasks', 'ocr_jobs']) {
  if (!hasColumn(table, 'learner_id')) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN learner_id TEXT NOT NULL DEFAULT 'default'`);
  }
}

db.exec(`
  UPDATE visualizations SET learner_id = '__global__' WHERE visualization_id LIKE 'preset:%';
  UPDATE documents SET hash = learner_id || ':' || hash WHERE instr(hash, ':') = 0;
  UPDATE media SET hash = learner_id || ':' || hash WHERE instr(hash, ':') = 0;
  CREATE INDEX IF NOT EXISTS idx_documents_learner ON documents(learner_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_questions_learner ON questions(learner_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_tasks_learner ON tasks(learner_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_exam_papers_learner ON exam_papers(learner_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_courseware_learner ON courseware(learner_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_media_learner ON media(learner_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_visualizations_learner ON visualizations(learner_id, created_at);
`);

const dailyCols = db.prepare('PRAGMA table_info(daily_practices)').all() as unknown as { name: string; pk: number }[];
const dailyPk = dailyCols.filter((c) => c.pk > 0).map((c) => c.name);
if (dailyPk.length === 1 && dailyPk[0] === 'date') {
  db.exec(`
    BEGIN;
    CREATE TABLE daily_practices_new (
      date TEXT NOT NULL,
      learner_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      total INTEGER NOT NULL,
      status TEXT NOT NULL,
      score REAL,
      created_at INTEGER NOT NULL,
      finished_at INTEGER,
      PRIMARY KEY (learner_id, date)
    );
    INSERT INTO daily_practices_new (date, learner_id, session_id, total, status, score, created_at, finished_at)
      SELECT date, learner_id, session_id, total, status, score, created_at, finished_at FROM daily_practices;
    DROP TABLE daily_practices;
    ALTER TABLE daily_practices_new RENAME TO daily_practices;
    CREATE INDEX IF NOT EXISTS idx_daily_practices_learner ON daily_practices(learner_id, date);
    COMMIT;
  `);
}

// RAG 数据治理：增量加列，不重建旧表；旧数据回填为已发布，避免上线即不可检索。
for (const [column, ddl] of [
  ['content_hash', 'TEXT'],
  ['version', 'INTEGER NOT NULL DEFAULT 1'],
  ['edition', 'TEXT'],
  ['publisher', 'TEXT'],
  ['authority_tier', 'INTEGER NOT NULL DEFAULT 3'],
  ['effective_from', 'INTEGER'],
  ['effective_to', 'INTEGER'],
  ['supersedes', 'TEXT'],
  ['language', 'TEXT'],
  ['quality_score', 'REAL'],
  ['governance_status', "TEXT NOT NULL DEFAULT 'published'"],
  ['license', 'TEXT'],
  ['visibility', "TEXT NOT NULL DEFAULT 'private'"],
] as const) {
  if (!hasColumn('documents', column)) db.exec(`ALTER TABLE documents ADD COLUMN ${column} ${ddl}`);
}

for (const [column, ddl] of [
  ['content_hash', 'TEXT'],
  ['heading_path', 'TEXT'],
  ['bbox', 'TEXT'],
  ['role', "TEXT NOT NULL DEFAULT 'content'"],
  ['start_ms', 'INTEGER'],
  ['end_ms', 'INTEGER'],
  ['quality_score', 'REAL'],
  ['conflict_group', 'TEXT'],
  ['canonical_chunk_id', 'TEXT'],
  ['governance_status', "TEXT NOT NULL DEFAULT 'active'"],
  ['embedding_model', 'TEXT'],
  ['embedding_version', 'TEXT'],
  ['simhash', 'TEXT'],
] as const) {
  if (!hasColumn('chunks', column)) db.exec(`ALTER TABLE chunks ADD COLUMN ${column} ${ddl}`);
}

db.exec(`
  UPDATE documents SET content_hash = substr(hash, instr(hash, ':') + 1)
    WHERE content_hash IS NULL AND instr(hash, ':') > 0;
  UPDATE documents SET governance_status = 'published'
    WHERE governance_status IS NULL;

  CREATE INDEX IF NOT EXISTS idx_documents_content_hash
    ON documents(learner_id, content_hash, version);
  CREATE INDEX IF NOT EXISTS idx_documents_governance
    ON documents(learner_id, governance_status);
  CREATE INDEX IF NOT EXISTS idx_chunks_hash ON chunks(document_id, content_hash);
  CREATE INDEX IF NOT EXISTS idx_chunks_conflict ON chunks(conflict_group);
  CREATE INDEX IF NOT EXISTS idx_chunks_governance ON chunks(governance_status);

  CREATE TABLE IF NOT EXISTS conflicts (
    conflict_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    chunk_a TEXT NOT NULL,
    chunk_b TEXT NOT NULL,
    document_a TEXT NOT NULL,
    document_b TEXT NOT NULL,
    conflict_type TEXT NOT NULL,
    severity TEXT NOT NULL,
    scope_key TEXT,
    evidence_a TEXT,
    evidence_b TEXT,
    judge_model TEXT,
    judge_confidence REAL,
    status TEXT NOT NULL DEFAULT 'open',
    resolution TEXT,
    preferred_chunk_id TEXT,
    resolved_by TEXT,
    resolved_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_conflicts_pair
    ON conflicts(chunk_a, chunk_b, conflict_type);
  CREATE INDEX IF NOT EXISTS idx_conflicts_status
    ON conflicts(learner_id, status, severity);

  CREATE TABLE IF NOT EXISTS quality_events (
    event_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    chunk_id TEXT,
    stage TEXT NOT NULL,
    metric TEXT NOT NULL,
    value REAL,
    threshold REAL,
    action TEXT NOT NULL,
    detail TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_quality_doc ON quality_events(document_id, created_at);

  CREATE TABLE IF NOT EXISTS governance_events (
    event_id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    document_id TEXT,
    chunk_id TEXT,
    action TEXT NOT NULL,
    actor TEXT,
    detail TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_governance_doc ON governance_events(document_id, created_at);

  CREATE TABLE IF NOT EXISTS source_rules (
    rule_id TEXT PRIMARY KEY,
    learner_id TEXT,
    match_type TEXT NOT NULL,
    match_value TEXT NOT NULL,
    authority_tier INTEGER NOT NULL,
    edition TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS term_aliases (
    alias TEXT PRIMARY KEY,
    canonical TEXT NOT NULL,
    subject TEXT,
    source TEXT,
    updated_at INTEGER NOT NULL
  );
`);

export interface DocumentRow {
  document_id: string;
  learner_id: string;
  filename: string;
  file_type: string;
  size: number;
  hash: string;
  subject: string | null;
  tags: string | null;
  source_path: string | null;
  status: string;
  chunk_count: number;
  error: string | null;
  created_at: number;
  content_hash?: string | null;
  version?: number;
  edition?: string | null;
  publisher?: string | null;
  authority_tier?: number;
  effective_from?: number | null;
  effective_to?: number | null;
  supersedes?: string | null;
  language?: string | null;
  quality_score?: number | null;
  governance_status?: string;
  license?: string | null;
  visibility?: string;
}

export interface ChunkRow {
  chunk_id: string;
  document_id: string;
  seq: number;
  text: string;
  text_plain: string;
  chapter: string | null;
  page: number | null;
  char_count: number;
  indexed: number;
  content_hash?: string | null;
  heading_path?: string | null;
  bbox?: string | null;
  role?: string;
  start_ms?: number | null;
  end_ms?: number | null;
  quality_score?: number | null;
  conflict_group?: string | null;
  canonical_chunk_id?: string | null;
  governance_status?: string;
  embedding_model?: string | null;
  embedding_version?: string | null;
  simhash?: string | null;
}

export interface OcrJobRow {
  document_id: string;
  learner_id: string;
  engine: string;
  status: string;
  total_pages: number;
  done_pages: number;
  low_confidence: number;
  failed_pages: number;
  current_page: number | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export interface OcrPageRow {
  document_id: string;
  page: number;
  status: string;
  engine: string | null;
  markdown: string;
  confidence: number;
  image_file: string | null;
  width: number | null;
  height: number | null;
  updated_at: number;
}

/**
 * 插入文档记录，创建时间由本函数补齐。
 * @param row 文档元数据与初始状态。
 */
export function insertDocument(row: Omit<DocumentRow, 'created_at'>): void {
  db.prepare(
    `INSERT INTO documents (document_id, learner_id, filename, file_type, size, hash, content_hash, version,
       edition, publisher, authority_tier, effective_from, effective_to, supersedes, language, quality_score,
       governance_status, license, visibility, subject, tags, source_path, status, chunk_count, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.document_id,
    row.learner_id,
    row.filename,
    row.file_type,
    row.size,
    row.hash,
    row.content_hash ?? null,
    row.version ?? 1,
    row.edition ?? null,
    row.publisher ?? null,
    row.authority_tier ?? 3,
    row.effective_from ?? null,
    row.effective_to ?? null,
    row.supersedes ?? null,
    row.language ?? null,
    row.quality_score ?? null,
    row.governance_status ?? 'published',
    row.license ?? null,
    row.visibility ?? 'private',
    row.subject,
    row.tags,
    row.source_path,
    row.status,
    row.chunk_count,
    row.error,
    Date.now(),
  );
}

/**
 * 批量插入文档切片，新切片默认未索引。
 * @param chunks 切片内容、顺序、章节与页码。
 */
export function insertChunks(chunks: Omit<ChunkRow, 'indexed'>[]): void {
  const stmt = db.prepare(
    `INSERT INTO chunks (chunk_id, document_id, seq, text, text_plain, chapter, page, char_count,
       content_hash, heading_path, bbox, role, start_ms, end_ms, quality_score, conflict_group,
       canonical_chunk_id, governance_status, embedding_model, embedding_version, simhash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const c of chunks) {
    stmt.run(
      c.chunk_id,
      c.document_id,
      c.seq,
      c.text,
      c.text_plain,
      c.chapter,
      c.page,
      c.char_count,
      c.content_hash ?? null,
      c.heading_path ?? null,
      c.bbox ?? null,
      c.role ?? 'content',
      c.start_ms ?? null,
      c.end_ms ?? null,
      c.quality_score ?? null,
      c.conflict_group ?? null,
      c.canonical_chunk_id ?? null,
      c.governance_status ?? 'active',
      c.embedding_model ?? null,
      c.embedding_version ?? null,
      c.simhash ?? null,
    );
  }
}

/**
 * 按学习者与内容哈希查找重复文档。
 * @param hash 哈希值。
 * @param learnerId 学习者作用域。
 * @returns 文档行或 undefined。
 */
export function findDocumentByHash(hash: string, learnerId = currentLearnerId()): DocumentRow | undefined {
  return db
    .prepare('SELECT * FROM documents WHERE hash = ? AND learner_id = ?')
    .get(hash, learnerId) as unknown as DocumentRow | undefined;
}

/**
 * 读取当前学习者的文档。
 * @param id 文档 ID。
 * @param learnerId 学习者作用域。
 * @returns 文档行或 undefined。
 */
export function getDocument(id: string, learnerId = currentLearnerId()): DocumentRow | undefined {
  return db
    .prepare('SELECT * FROM documents WHERE document_id = ? AND learner_id = ?')
    .get(id, learnerId) as unknown as DocumentRow | undefined;
}

/**
 * 列出学习者文档，按创建时间倒序。
 * @param learnerId 学习者作用域。
 * @returns 文档列表。
 */
export function listDocuments(learnerId = currentLearnerId()): DocumentRow[] {
  return db
    .prepare('SELECT * FROM documents WHERE learner_id = ? ORDER BY created_at DESC')
    .all(learnerId) as unknown as DocumentRow[];
}

/**
 * 按顺序读取文档切片，并校验文档归属。
 * @param documentId 文档 ID。
 * @param learnerId 学习者作用域。
 * @returns 切片列表。
 */
export function listChunks(documentId: string, learnerId = currentLearnerId()): ChunkRow[] {
  return db
    .prepare(
      `SELECT c.* FROM chunks c JOIN documents d ON d.document_id = c.document_id
       WHERE c.document_id = ? AND d.learner_id = ? ORDER BY c.seq`,
    )
    .all(documentId, learnerId) as unknown as ChunkRow[];
}

/**
 * 更新文档状态、切片数或错误信息。
 * @param id 文档 ID。
 * @param patch 需要更新的字段。
 * @param learnerId 学习者作用域。
 */
export function updateDocument(
  id: string,
  patch: {
    status?: string;
    chunk_count?: number;
    error?: string | null;
    content_hash?: string | null;
    version?: number;
    edition?: string | null;
    publisher?: string | null;
    authority_tier?: number;
    effective_from?: number | null;
    effective_to?: number | null;
    supersedes?: string | null;
    language?: string | null;
    quality_score?: number | null;
    governance_status?: string;
    license?: string | null;
    visibility?: string;
  },
  learnerId = currentLearnerId(),
): void {
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      fields.push(`${key} = ?`);
      values.push(value);
    }
  }
  if (fields.length === 0) return;
  values.push(id, learnerId);
  db.prepare(`UPDATE documents SET ${fields.join(', ')} WHERE document_id = ? AND learner_id = ?`).run(...values);
}

/**
 * 按内容哈希与版本查找文档，供去重和版本链使用。
 * @param contentHash 纯 sha256。
 * @param version 版本号。
 * @param learnerId 学习者作用域。
 * @returns 文档行或 undefined。
 */
export function findDocumentByContentHash(
  contentHash: string,
  version = 1,
  learnerId = currentLearnerId(),
): DocumentRow | undefined {
  return db
    .prepare('SELECT * FROM documents WHERE content_hash = ? AND version = ? AND learner_id = ?')
    .get(contentHash, version, learnerId) as unknown as DocumentRow | undefined;
}

/**
 * 按治理状态列出文档，供待复核/隔离列表使用。
 * @param status 治理状态。
 * @param learnerId 学习者作用域。
 * @returns 文档列表。
 */
export function listDocumentsByGovernance(
  status: string,
  learnerId = currentLearnerId(),
): DocumentRow[] {
  return db
    .prepare('SELECT * FROM documents WHERE learner_id = ? AND governance_status = ? ORDER BY created_at DESC')
    .all(learnerId, status) as unknown as DocumentRow[];
}

/**
 * 记录一次质量评分事件。
 * @param row 文档、指标、阈值与动作。
 */
export function insertQualityEvent(row: {
  learner_id: string;
  document_id: string;
  chunk_id?: string | null;
  stage: string;
  metric: string;
  value?: number | null;
  threshold?: number | null;
  action: string;
  detail?: string | null;
}): void {
  db.prepare(
    `INSERT INTO quality_events (event_id, learner_id, document_id, chunk_id, stage, metric, value, threshold, action, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    row.learner_id,
    row.document_id,
    row.chunk_id ?? null,
    row.stage,
    row.metric,
    row.value ?? null,
    row.threshold ?? null,
    row.action,
    row.detail ?? null,
    Date.now(),
  );
}

/**
 * 记录一次治理动作，供审计和回滚。
 * @param row 文档/切片、动作、操作者与详情。
 */
export function insertGovernanceEvent(row: {
  learner_id: string;
  document_id?: string | null;
  chunk_id?: string | null;
  action: string;
  actor?: string | null;
  detail?: string | null;
}): void {
  db.prepare(
    `INSERT INTO governance_events (event_id, learner_id, document_id, chunk_id, action, actor, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    row.learner_id,
    row.document_id ?? null,
    row.chunk_id ?? null,
    row.action,
    row.actor ?? null,
    row.detail ?? null,
    Date.now(),
  );
}

/**
 * 更新单个切片的治理字段。
 * @param chunkId 切片 ID。
 * @param patch 需要更新的字段。
 */
export function updateChunk(
  chunkId: string,
  patch: {
    content_hash?: string | null;
    heading_path?: string | null;
    bbox?: string | null;
    role?: string;
    quality_score?: number | null;
    conflict_group?: string | null;
    canonical_chunk_id?: string | null;
    governance_status?: string;
    embedding_model?: string | null;
    embedding_version?: string | null;
    simhash?: string | null;
  },
): void {
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      fields.push(`${key} = ?`);
      values.push(value);
    }
  }
  if (fields.length === 0) return;
  values.push(chunkId);
  db.prepare(`UPDATE chunks SET ${fields.join(', ')} WHERE chunk_id = ?`).run(...values);
}

/**
 * 按内容哈希查找已入库切片，限定同一学习者与教材版本，避免跨租户/跨版本去重。
 * @param contentHash 切片文本哈希。
 * @param learnerId 学习者作用域。
 * @param scope 学科与教材版本；未提供时按 NULL 处理。
 * @returns 命中的切片或 undefined。
 */
export function findChunkByContentHash(
  contentHash: string,
  learnerId = currentLearnerId(),
  scope: { subject?: string | null; edition?: string | null } = {},
): ChunkRow | undefined {
  const conditions = ['d.learner_id = ?', 'c.content_hash = ?', "c.governance_status = 'active'"];
  const values: (string | number)[] = [learnerId, contentHash];
  if (scope.subject !== undefined) {
    conditions.push(scope.subject ? 'd.subject = ?' : 'd.subject IS NULL');
    if (scope.subject) values.push(scope.subject);
  }
  if (scope.edition !== undefined) {
    conditions.push(scope.edition ? 'd.edition = ?' : 'd.edition IS NULL');
    if (scope.edition) values.push(scope.edition);
  }
  return db
    .prepare(
      `SELECT c.* FROM chunks c JOIN documents d ON d.document_id = c.document_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY c.document_id, c.seq LIMIT 1`,
    )
    .get(...values) as unknown as ChunkRow | undefined;
}

/**
 * 查询切片当前关联的冲突组与裁决状态。
 * @param chunkIds 切片 ID 列表。
 * @param learnerId 学习者作用域。
 * @returns 以 chunk_id 为键的冲突信息。
 */
export function getChunkConflictInfo(
  chunkIds: string[],
  learnerId = currentLearnerId(),
): Map<string, { group: string; status: 'open' | 'resolved'; type: string }> {
  const unique = [...new Set(chunkIds.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const placeholders = unique.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT c.chunk_id, c.conflict_group, f.status, f.conflict_type
       FROM chunks c JOIN documents d ON d.document_id = c.document_id
       LEFT JOIN conflicts f ON f.conflict_id = c.conflict_group
       WHERE d.learner_id = ? AND c.chunk_id IN (${placeholders})`,
    )
    .all(learnerId, ...unique) as unknown as {
      chunk_id: string;
      conflict_group: string | null;
      status: string | null;
      conflict_type: string | null;
    }[];
  const result = new Map<string, { group: string; status: 'open' | 'resolved'; type: string }>();
  for (const row of rows) {
    if (!row.conflict_group || row.status !== 'open' && row.status !== 'resolved') continue;
    result.set(row.chunk_id, {
      group: row.conflict_group,
      status: row.status,
      type: row.conflict_type ?? 'other',
    });
  }
  return result;
}

/**
 * 删除文档及其切片。
 * @param id 文档 ID。
 * @param learnerId 学习者作用域。
 */
export function deleteDocument(id: string, learnerId = currentLearnerId()): void {
  if (!getDocument(id, learnerId)) return;
  db.prepare('DELETE FROM chunks WHERE document_id = ?').run(id);
  db.prepare('DELETE FROM documents WHERE document_id = ? AND learner_id = ?').run(id, learnerId);
  db.prepare('DELETE FROM ocr_pages WHERE document_id = ?').run(id);
  db.prepare('DELETE FROM ocr_jobs WHERE document_id = ?').run(id);
}

/**
 * 读取文档当前 OCR 任务。
 * @param documentId 文档 ID。
 * @returns OCR 任务或 undefined。
 */
export function getOcrJob(documentId: string): OcrJobRow | undefined {
  return db.prepare('SELECT * FROM ocr_jobs WHERE document_id = ?').get(documentId) as unknown as
    | OcrJobRow
    | undefined;
}

/**
 * 按状态读取 OCR 任务，用于启动恢复。
 * @param statuses 状态列表。
 * @returns 任务列表。
 */
export function listOcrJobs(statuses: string[]): OcrJobRow[] {
  const placeholders = statuses.map(() => '?').join(',');
  return db
    .prepare(`SELECT * FROM ocr_jobs WHERE status IN (${placeholders})`)
    .all(...statuses) as unknown as OcrJobRow[];
}

/**
 * 插入新 OCR 任务。
 * @param row 任务页数、状态和进度。
 */
export function saveOcrJob(row: Omit<OcrJobRow, 'created_at' | 'updated_at'> & { created_at?: number }): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO ocr_jobs (document_id, learner_id, engine, status, total_pages, done_pages, low_confidence, failed_pages, current_page, error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(document_id) DO UPDATE SET
       engine = excluded.engine, status = excluded.status, total_pages = excluded.total_pages,
       done_pages = excluded.done_pages, low_confidence = excluded.low_confidence,
       failed_pages = excluded.failed_pages, current_page = excluded.current_page,
       error = excluded.error, updated_at = excluded.updated_at`,
  ).run(
    row.document_id,
    row.learner_id,
    row.engine,
    row.status,
    row.total_pages,
    row.done_pages,
    row.low_confidence,
    row.failed_pages,
    row.current_page,
    row.error,
    row.created_at ?? now,
    now,
  );
}

/**
 * 按页码读取文档 OCR 页面。
 * @param documentId 文档 ID。
 * @returns 页面列表。
 */
export function listOcrPages(documentId: string): OcrPageRow[] {
  return db
    .prepare('SELECT * FROM ocr_pages WHERE document_id = ? ORDER BY page')
    .all(documentId) as unknown as OcrPageRow[];
}

/**
 * 读取单页 OCR 结果。
 * @param documentId 文档 ID。
 * @param page 页码。
 * @returns 页面或 undefined。
 */
export function getOcrPage(documentId: string, page: number): OcrPageRow | undefined {
  return db
    .prepare('SELECT * FROM ocr_pages WHERE document_id = ? AND page = ?')
    .get(documentId, page) as unknown as OcrPageRow | undefined;
}

/**
 * 插入或更新单页 OCR 文本、状态和置信度。
 * @param row 页面结果。
 */
export function saveOcrPage(row: Omit<OcrPageRow, 'updated_at'>): void {
  db.prepare(
    `INSERT INTO ocr_pages (document_id, page, status, engine, markdown, confidence, image_file, width, height, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(document_id, page) DO UPDATE SET
       status = excluded.status, engine = excluded.engine, markdown = excluded.markdown,
       confidence = excluded.confidence, image_file = excluded.image_file,
       width = excluded.width, height = excluded.height, updated_at = excluded.updated_at`,
  ).run(
    row.document_id,
    row.page,
    row.status,
    row.engine,
    row.markdown,
    row.confidence,
    row.image_file,
    row.width,
    row.height,
    Date.now(),
  );
}

/**
 * 删除文档全部 OCR 页面，供重做任务使用。
 * @param documentId 文档 ID。
 */
export function clearOcrPages(documentId: string): void {
  db.prepare('DELETE FROM ocr_pages WHERE document_id = ?').run(documentId);
}

/**
 * 标记文档全部切片已成功写入向量库。
 * @param documentId 文档 ID。
 */
export function markChunksIndexed(documentId: string): void {
  db.prepare('UPDATE chunks SET indexed = 1 WHERE document_id = ?').run(documentId);
}

/**
 * 返回当前 SQLite 文件路径，供备份和诊断使用。
 * @returns 数据库绝对路径。
 */
export function dbPath(): string {
  return resolve(dataDir, 'edu.db');
}

export { dirname };