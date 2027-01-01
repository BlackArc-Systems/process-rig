import { DatabaseSync } from 'node:sqlite'

export function openRunStore(path) {
  const lease = new DatabaseSync(path + '.control')
  try {
    lease.exec('BEGIN IMMEDIATE')
  } catch (cause) {
    lease.close()
    throw new Error('Another control plane already owns this data directory', { cause })
  }
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      document TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS repositories (
      id TEXT PRIMARY KEY,
      path TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS threads_queue ON threads(status, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS automation_run ON threads(json_extract(document, '$.automationKey'))
      WHERE json_extract(document, '$.automationKey') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS hook_tree ON threads(json_extract(document, '$.hookRootId'))
      WHERE json_extract(document, '$.hookRootId') IS NOT NULL;
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL REFERENCES threads(id),
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_timeline ON events(thread_id, id);
    CREATE TABLE IF NOT EXISTS lifecycle_jobs (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id),
      pending INTEGER NOT NULL DEFAULT 1,
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS lifecycle_pending ON lifecycle_jobs(pending);
    CREATE INDEX IF NOT EXISTS lifecycle_thread ON lifecycle_jobs(thread_id);
    CREATE TABLE IF NOT EXISTS factory_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      factory_id TEXT NOT NULL,
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS factory_audit_timeline ON factory_audit(factory_id, id DESC);
    CREATE TABLE IF NOT EXISTS stage_data (
      thread_id TEXT NOT NULL REFERENCES threads(id),
      name TEXT NOT NULL,
      version INTEGER NOT NULL,
      value TEXT NOT NULL,
      producer TEXT NOT NULL,
      behavior TEXT,
      behavior_version TEXT,
      digest TEXT,
      source_commit TEXT,
      inputs_digest TEXT,
      attempt INTEGER,
      demo INTEGER NOT NULL DEFAULT 0,
      files TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, name, version)
    );
    CREATE INDEX IF NOT EXISTS stage_data_cache ON stage_data(thread_id, name, digest, inputs_digest);
  `)
  // Records from a stage that reads a private workspace: Studio shows keys, size and digest unless asked.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('stage_data') WHERE name = 'private'").get()) {
    db.exec('ALTER TABLE stage_data ADD COLUMN private INTEGER NOT NULL DEFAULT 0')
  }

  const select = db.prepare('SELECT document FROM threads WHERE id = ?')
  const list = db.prepare(`SELECT document FROM threads WHERE coalesce(json_extract(document, '$.factoryId'), 'default') = ?
    ORDER BY created_at DESC, id DESC LIMIT 500`)
  const automation = db.prepare(`SELECT document FROM threads WHERE json_extract(document, '$.automationKey') = ?`)
  const pendingDelivery = db.prepare(`SELECT document FROM threads WHERE status = 'completed'
    AND json_extract(document, '$.artifact.delivery.status') IN ('queued','running') ORDER BY created_at LIMIT 1`)
  // Runs from a Jira ticket with a pull request that is not merged or closed yet.
  const openTickets = db.prepare(`SELECT id FROM threads WHERE status = 'completed'
    AND json_extract(document, '$.artifact.delivery.status') = 'completed'
    AND json_extract(document, '$.eventContext.reference.kind') = 'jira'
    AND json_extract(document, '$.ticket.finished') IS NULL ORDER BY created_at`)
  const inboundEvents = db.prepare(`SELECT json_extract(document, '$.eventContext') AS document FROM threads
    WHERE coalesce(json_extract(document, '$.factoryId'), 'default') = ? AND json_extract(document, '$.eventContext') IS NOT NULL`)
  const byStatus = db.prepare('SELECT document FROM threads WHERE status = ? ORDER BY created_at, id')
  const put = db.prepare(`
    INSERT INTO threads (id,status,created_at,document) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status, document=excluded.document
  `)
  const insertEvent = db.prepare('INSERT INTO events (thread_id, document) VALUES (?, ?)')
  const selectEvents = db.prepare('SELECT id, document FROM events WHERE thread_id = ? ORDER BY id')
  const insertJob = db.prepare('INSERT INTO lifecycle_jobs (id,thread_id,document) VALUES (?,?,?)')
  const pendingJobs = db.prepare('SELECT id,thread_id,document FROM lifecycle_jobs WHERE pending = 1 ORDER BY rowid LIMIT 100')
  const finishJob = db.prepare("UPDATE lifecycle_jobs SET pending = 0, document = '{}' WHERE id = ?")
  const sizeOfHookTree = db.prepare("SELECT count(*) AS count FROM threads WHERE json_extract(document, '$.hookRootId') = ?")
  const countJobs = db.prepare('SELECT count(*) AS count FROM lifecycle_jobs WHERE thread_id = ?')
  const insertAudit = db.prepare('INSERT INTO factory_audit (factory_id,document) VALUES (?,?)')
  const selectAudit = db.prepare('SELECT id,document FROM factory_audit WHERE factory_id = ? ORDER BY id DESC LIMIT 100')
  const insertData = db.prepare(`INSERT INTO stage_data (thread_id,name,version,value,producer,behavior,behavior_version,digest,
    source_commit,inputs_digest,attempt,demo,files,created_at,private)
    VALUES (?,?,(SELECT coalesce(max(version),0)+1 FROM stage_data WHERE thread_id = ? AND name = ?),?,?,?,?,?,?,?,?,?,?,?,?)
    RETURNING version`)
  const dataColumns = 'thread_id,name,version,value,producer,behavior,behavior_version,digest,source_commit,inputs_digest,attempt,demo,files,created_at,private'
  const latestData = db.prepare(`SELECT ${dataColumns} FROM stage_data WHERE thread_id = ? AND name = ? ORDER BY version DESC LIMIT 1`)
  const versionData = db.prepare(`SELECT ${dataColumns} FROM stage_data WHERE thread_id = ? AND name = ? AND version = ?`)
  const cachedData = db.prepare(`SELECT ${dataColumns} FROM stage_data WHERE thread_id = ? AND name = ? AND digest = ? AND inputs_digest = ?
    ORDER BY version DESC LIMIT 1`)
  const listData = db.prepare(`SELECT ${dataColumns} FROM stage_data WHERE thread_id = ? ORDER BY name, version`)
  const removeData = db.prepare('DELETE FROM stage_data WHERE thread_id = ?')
  const removeEvents = db.prepare('DELETE FROM events WHERE thread_id = ?')
  const removeJobs = db.prepare('DELETE FROM lifecycle_jobs WHERE thread_id = ?')
  const removeThread = db.prepare('DELETE FROM threads WHERE id = ?')
  const dataRow = (row) => row && {
    threadId: row.thread_id, name: row.name, version: row.version, value: JSON.parse(row.value), producer: row.producer,
    behavior: row.behavior ?? undefined, behaviorVersion: row.behavior_version ?? undefined, digest: row.digest ?? undefined,
    sourceCommit: row.source_commit ?? undefined, inputsDigest: row.inputs_digest ?? undefined, attempt: row.attempt ?? undefined,
    demo: row.demo === 1, files: row.files ? JSON.parse(row.files) : [], createdAt: row.created_at, ...(row.private === 1 && { private: true }),
  }
  const unpack = (row) => row && JSON.parse(row.document)
  const get = (id) => unpack(select.get(id))
  const project = db.prepare('SELECT document FROM projects WHERE id = ?')
  const projects = db.prepare("SELECT document FROM projects ORDER BY json_extract(document, '$.name') COLLATE NOCASE, id")
  const createProject = db.prepare('INSERT INTO projects (id, document) VALUES (?, ?)')
  const updateProject = db.prepare('UPDATE projects SET document = ? WHERE id = ?')
  const repositories = db.prepare('SELECT id, path FROM repositories ORDER BY id')
  const createRepository = db.prepare('INSERT INTO repositories (id, path) VALUES (?, ?)')

  function save(thread, type, message, data, jobs = [], finishedJob) {
    const time = new Date().toISOString()
    const next = { ...thread, updatedAt: time }
    const event = { type, message, time, stageId: data?.stageId ?? thread.stageId, data }
    db.exec('BEGIN IMMEDIATE')
    try {
      put.run(next.id, next.status, next.createdAt, JSON.stringify(next))
      const { lastInsertRowid } = insertEvent.run(next.id, JSON.stringify(event))
      for (const job of jobs) {
        const id = 'hook:' + lastInsertRowid + ':' + job.rule.id
        insertJob.run(id, next.id, JSON.stringify(job))
      }
      if (finishedJob) finishJob.run(finishedJob)
      db.exec('COMMIT')
      return next
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    get, save,
    project: (id) => unpack(project.get(id)),
    projects: () => projects.all().map(unpack),
    createProject: (entry) => createProject.run(entry.id, JSON.stringify(entry)),
    updateProject: (entry) => updateProject.run(JSON.stringify(entry), entry.id),
    repositories: () => repositories.all(),
    createRepository: (id, path) => createRepository.run(id, path),
    pendingJobs: () => pendingJobs.all().map((row) => ({ ...unpack(row), id: row.id, parentId: row.thread_id })),
    hookTreeSize: (id) => sizeOfHookTree.get(id).count,
    jobCount: (id) => countJobs.get(id).count,
    list: (factoryId = 'default') => list.all(factoryId).map(unpack),
    pendingDelivery: () => unpack(pendingDelivery.get()),
    openTickets: () => openTickets.all().map(({ id }) => id),
    byAutomation: (key) => unpack(automation.get(key)),
    inboundEvents: (factoryId) => inboundEvents.all(factoryId).map(unpack),
    byStatus: (status) => byStatus.all(status).map(unpack),
    events: (id) => selectEvents.all(id).map((row) => ({ id: row.id, ...unpack(row) })),
    recordAudit(factoryId, type, message, data) {
      insertAudit.run(factoryId, JSON.stringify({ time: new Date().toISOString(), type, message, data }))
    },
    audit: (factoryId) => selectAudit.all(factoryId).map((row) => ({ id: row.id, ...unpack(row) })),
    // Stage data: typed records, append-only, versioned per thread and name.
    insertData(record) {
      const { version } = insertData.get(record.threadId, record.name, record.threadId, record.name, record.text, record.producer,
        record.behavior ?? null, record.behaviorVersion ?? null, record.digest ?? null, record.sourceCommit ?? null,
        record.inputsDigest ?? null, record.attempt ?? null, record.demo ? 1 : 0,
        record.files?.length ? JSON.stringify(record.files) : null, new Date().toISOString(), record.private ? 1 : 0)
      return version
    },
    data: (threadId, name, version) => dataRow(version === undefined ? latestData.get(threadId, name) : versionData.get(threadId, name, version)),
    cachedData: (threadId, name, digest, inputsDigest) => dataRow(cachedData.get(threadId, name, digest, inputsDigest)),
    listData: (threadId) => listData.all(threadId).map(dataRow),
    deleteThread(id) {
      db.exec('BEGIN IMMEDIATE')
      try {
        removeData.run(id)
        removeJobs.run(id)
        removeEvents.run(id)
        removeThread.run(id)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close() {
      db.close()
      lease.close()
    },
  }
}
