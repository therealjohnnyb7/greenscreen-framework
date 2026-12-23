-- Green Screen. D1 schema.
-- assets: uploaded files in R2 (src/<id>.<ext>); derived files der/<id>/*; meta = probe facts, transcript, thumbs.
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'unknown',      -- video | image | audio | unknown (until prepared)
  name TEXT NOT NULL,
  key TEXT NOT NULL,                         -- R2 key of the uploaded file
  type TEXT NOT NULL DEFAULT '',             -- content type
  size INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploading',  -- uploading | queued | preparing | ready | failed
  error TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS assets_recent ON assets (deleted_at, created_at DESC);

-- projects: spec = JSON (src/lib/spec.ts). rev increments on every save (PUT must send the rev it read).
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  spec TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  folder_id TEXT,         -- folders.id, null = top level
  archived_at INTEGER     -- set = archived: hidden from Projects and folders, listed under Archived
);
CREATE INDEX IF NOT EXISTS projects_recent ON projects (deleted_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS projects_folder ON projects (folder_id);

-- On deletion, move projects and subfolders up one level.
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES folders(id),
  name TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  kind TEXT,              -- persona | unassigned | tests | session | NULL (made by hand)
  persona_id INTEGER,     -- persona of a persona folder or session folder
  plan_id TEXT,           -- the plan or hook batch that made a session folder
  former_name TEXT        -- the name before the organise migration renamed it
);

CREATE INDEX IF NOT EXISTS folders_parent ON folders(parent_id);
CREATE UNIQUE INDEX IF NOT EXISTS folders_persona_root ON folders(persona_id) WHERE kind='persona' AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS folders_system_root ON folders(kind) WHERE kind IN ('unassigned','tests') AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS folders_plan ON folders(plan_id);
-- organise migration log: one row per changed value; POST /api/organise/undo {batch} puts values back.
CREATE TABLE IF NOT EXISTS organise_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL, at INTEGER NOT NULL, by TEXT,
  target TEXT NOT NULL, target_id TEXT NOT NULL, field TEXT NOT NULL, old_value TEXT, new_value TEXT, reason TEXT, undone_at INTEGER
);
CREATE INDEX IF NOT EXISTS organise_log_batch ON organise_log(batch, id);

-- jobs for the render node: prepare an asset, or render a project (spec frozen at queue time).
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                        -- prepare | render
  asset_id TEXT,
  project_id TEXT,
  project_rev INTEGER,
  spec TEXT,                                 -- render: the spec as queued
  quality TEXT NOT NULL DEFAULT 'final',     -- preview | final
  params TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued',     -- queued | running | done | failed | cancelled
  progress REAL NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  error TEXT,
  result TEXT,                               -- JSON: output_key, poster_key, duration, size, ...
  worker TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  heartbeat_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS jobs_queue ON jobs (status, created_at);
CREATE INDEX IF NOT EXISTS jobs_project ON jobs (project_id, created_at DESC);

-- multipart uploads in progress (R2 upload id -> key / asset)
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  asset_id TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- plans (planner): script + avatar -> VidLab clips -> project. data = JSON (src/lib/plan.ts PlanData). rev = write lock.
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft',      -- draft | generating | assembling | done | attention
  project_id TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS plans_recent ON plans (deleted_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS plans_open ON plans (status, deleted_at);
CREATE INDEX IF NOT EXISTS plans_project ON plans (project_id);

-- Avatars: a named person for the planner: up to 10 reference photos (library image assets) and a note.
CREATE TABLE IF NOT EXISTS avatars (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  video_prompt TEXT NOT NULL DEFAULT '',
  photos TEXT NOT NULL DEFAULT '[]',          -- JSON array of image asset ids, first = main photo
  created_by TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS avatars_recent ON avatars (deleted_at, updated_at DESC);

-- exports sent to the optional publisher service (worker/publisher.ts).
CREATE TABLE IF NOT EXISTS publisher_sends (
  id TEXT PRIMARY KEY, batch TEXT, project_id TEXT NOT NULL, job_id TEXT NOT NULL DEFAULT '', pool_id TEXT NOT NULL, pool_name TEXT,
  title TEXT NOT NULL DEFAULT '', caption TEXT NOT NULL DEFAULT '', score REAL,
  status TEXT NOT NULL,  -- queued | sending | waiting | assigned | published | failed | expired | overflow | cancelled
  remote_key TEXT, remote_thumb_key TEXT, remote_slide_keys TEXT, remote_item TEXT, remote_post TEXT, account TEXT, post_at INTEGER, permalink TEXT, note TEXT, tries INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS publisher_sends_project ON publisher_sends (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS publisher_sends_open ON publisher_sends (status, updated_at);
CREATE INDEX IF NOT EXISTS publisher_sends_job ON publisher_sends (job_id, pool_id);

CREATE TABLE IF NOT EXISTS hook_styles (
  id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hook_projects (
  project_id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, segment_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hooks_plan ON hook_projects(plan_id);

CREATE TABLE IF NOT EXISTS project_variations (
  project_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  source_rev INTEGER NOT NULL,
  treatment INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS variations_source ON project_variations(source_id);
CREATE TABLE IF NOT EXISTS brands (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  images TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS project_copies (
  project_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  source_rev INTEGER NOT NULL
);

-- Uniqueness checks (worker/similar.ts): a copy of each check queued in the similarity service , and one
-- score per render job (the highest grade over all its checks).
CREATE TABLE IF NOT EXISTS similar_checks (
  id TEXT PRIMARY KEY,                       -- the similarity service's check id
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,                      -- queued | running | done | error | gone
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  done_at INTEGER,
  data TEXT NOT NULL                         -- JSON: items, videos (grade, result, reason, vs), pairs
);
CREATE INDEX IF NOT EXISTS similar_checks_recent ON similar_checks (created_at DESC);
CREATE INDEX IF NOT EXISTS similar_checks_open ON similar_checks (status);
CREATE TABLE IF NOT EXISTS job_scores (
  job_id TEXT PRIMARY KEY,
  project_id TEXT,
  check_id TEXT NOT NULL,
  grade REAL NOT NULL,
  result TEXT NOT NULL,                      -- PASS | FLAG
  signal TEXT,                               -- words_sim | hook_sim | chroma_sim | sscd_mean
  vs_job TEXT, vs_project TEXT, vs_name TEXT, -- the closest other video
  checked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS job_scores_project ON job_scores (project_id);

CREATE TABLE IF NOT EXISTS personas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  data TEXT NOT NULL CHECK(json_valid(data)),
  rev INTEGER NOT NULL DEFAULT 1
);

-- Accessories for plans (hats, mics, bags…): one library photo each, shared by every persona. Plans keep their own copy.
CREATE TABLE IF NOT EXISTS accessories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  image TEXT NOT NULL,        -- library image asset
  created_at INTEGER NOT NULL
);
