/** 與 packages/studio/models.py 的 to_dict() 對應。 */

export type Stage =
  | 'collect' | 'organize' | 'ideate' | 'write' | 'edit' | 'scheduled' | 'published' | 'archived';

export type Platform =
  | 'blog' | 'facebook' | 'instagram' | 'threads' | 'linkedin' | 'newsletter' | 'video_script' | 'podcast' | 'youtube';

/** 卡片類型代碼；清單可在後台「卡片類型」設定，預設五種見 cardKinds.ts。 */
export type CardKind = string;

export type InboxKind = 'text' | 'link' | 'image';
export type InboxStatus = 'new' | 'organized' | 'archived';

export type RevisionKind = 'autosave' | 'named' | 'published';

export type TagTargetType = 'project' | 'document' | 'card' | 'inbox_item';

export interface StudioTag {
  id: number;
  name: string;
  created_at?: string | null;
  counts?: Record<string, number>;
  total?: number;
}

export interface Pagination {
  page: number;
  pages: number;
  per_page: number;
  total: number;
  has_next: boolean;
  has_prev: boolean;
}

export interface Project {
  id: number;
  title: string;
  slug: string;
  stage: Stage;
  thesis: string | null;
  description: string | null;
  cover_image: string | null;
  owner_id: number | null;
  attributes: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
  tags?: StudioTag[];
  document_counts?: Record<string, number>;
  progress?: ProjectListProgress;
}

export interface ProjectListProgress {
  planned: number;
  published: number;
  scheduled: number;
  total_docs: number;
  overdue: boolean;
}

export interface ContentSummary {
  id: number;
  title: string;
  slug: string;
  status: string;
  published_at: string | null;
  updated_at: string | null;
  language?: string;
}

export interface ArticleSettings {
  summary: string | null; slug: string; featured_image: string | null; cover_image: string | null;
  meta_title: string | null; meta_description: string | null; author_id: number | null;
  category_id: number | null; tag_ids: number[];
}
export interface EditorOptions {
  default_language: string; enabled: boolean; languages: string[]; language_names: Record<string,string>;
  authors: {id:number;name:string}[]; categories: {id:number;name:string}[]; tags: {id:number;name:string}[];
}
export interface Document {
  work_id: string;
  language: string;
  translation_source_id?: number | null;
  language_versions?: Document[];
  source_changed?: boolean;
  source_title?: string | null;
  article_settings?: ArticleSettings | null;
  id: number;
  project_id: number;
  platform: Platform;
  title: string | null;
  body?: string | null;
  stage: Stage;
  content_id: number | null;
  scheduled_at: string | null;
  published_at: string | null;
  published_url: string | null;
  current_revision_id: number | null;
  attributes: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
  tags?: StudioTag[];
  project?: { id: number; title: string; stage?: Stage };
  content?: ContentSummary | null;
  cards?: Card[];
  latest_revision?: Revision | null;
  revision_count?: number;
}

export interface Revision {
  id: number;
  document_id: number;
  kind: RevisionKind;
  label: string | null;
  title: string | null;
  body?: string | null;
  body_length: number;
  created_by: number | null;
  created_at: string | null;
}

export interface Card {
  id: number;
  kind: CardKind;
  title: string;
  body: string | null;
  source_url: string | null;
  source_note: string | null;
  status: 'active' | 'archived';
  created_by: number | null;
  attributes: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
  tags?: StudioTag[];
  ref_count?: number;
  refs?: CardRef[];
  related_cards?: Card[];
}

export interface CardRef {
  id: number;
  card_id: number;
  target_type: 'project' | 'document';
  target_id: number;
  created_at: string | null;
  title?: string | null;
  platform?: Platform | null;
  project_id?: number | null;
}

export interface InboxItem {
  id: number;
  kind: InboxKind;
  title: string | null;
  body: string | null;
  url: string | null;
  file_id: number | null;
  file_url: string | null;
  status: InboxStatus;
  project_id: number | null;
  card_id: number | null;
  created_by: number | null;
  created_at: string | null;
  tags?: StudioTag[];
}

export interface Source {
  id: number;
  project_id: number;
  title: string | null;
  url: string | null;
  note: string | null;
  file_id: number | null;
  file_url: string | null;
  inbox_item_id: number | null;
  created_at: string | null;
}

export interface ProjectDetail extends Project {
  documents: Document[];
  sources: Source[];
  cards: Card[];
}

export interface TodayResponse {
  now: string;
  recent: Document[];
  pending: Document[];
  upcoming: Document[];
  inbox: { count: number; items: InboxItem[] };
  project_stage_counts: Record<string, number>;
  flow_counts: Record<'capture' | 'organize' | 'write' | 'adapt' | 'publish', number>;
}

export interface ContentStatus {
  bound: boolean;
  content?: ContentSummary;
  content_newer?: boolean;
  diverged?: boolean;
}

export interface SearchResults {
  q: string;
  total?: number;
  results: {
    projects?: Array<{ id: number; title: string; stage: Stage; snippet: string }>;
    documents?: Array<{ id: number; title: string | null; platform: Platform; stage: Stage; project_id: number; project_title: string; snippet: string }>;
    revisions?: Array<{ id: number; label: string | null; kind: RevisionKind; title: string | null; document_id: number; platform: Platform; created_at: string | null; snippet: string }>;
    cards?: Array<{ id: number; title: string; kind: CardKind; status: string; snippet: string }>;
    tags?: StudioTag[];
    sources?: Array<{ id: number; title: string | null; url: string | null; project_id: number; project_title: string; snippet: string }>;
    inbox?: Array<{ id: number; title: string | null; kind: InboxKind; status: InboxStatus; snippet: string }>;
    files?: Array<{ id: number; filename: string; public_url: string; mime_type: string | null; snippet: string }>;
    articles?: Array<{ id: number; title: string; slug: string; status: string; document_id: number | null; snippet: string }>;
  };
}

// ==================== 集數矩陣（Episode Matrix） ====================

export type LinkStatus = 'draft' | 'ready' | 'published' | 'broken';

export interface ExternalLink {
  id?: string;
  type: string;
  label: string;
  url: string;
  language: string;
  status: LinkStatus;
  note?: string;
  updated_at?: string;
}

export interface EpisodeMatrixLanguage {
  code: string;
  label: string;
  owner: string;
  active: boolean;
}

export interface EpisodeMatrixPlatform {
  code: Platform;
  label: string;
  slots: number;
  lead_days: number;
}

export interface EpisodeMatrixConfig {
  enabled: boolean;
  master_language: string;
  episode_code_format: string;
  languages: EpisodeMatrixLanguage[];
  platforms: EpisodeMatrixPlatform[];
  language_platforms: Record<string, Platform[]>;
  link_types: string[];
}

export interface EpisodeMatrixConfigResponse {
  config: EpisodeMatrixConfig;
  preset: EpisodeMatrixConfig;
  platforms: Platform[];
  link_types: string[];
  link_statuses: LinkStatus[];
}

export type MatrixDocBadge = 'review_pending' | 'overdue' | 'missing_link' | 'source_changed';

export interface MatrixDocument extends Document {
  badges: MatrixDocBadge[];
  effective_owner: string;
}

export interface MatrixColumn {
  code: string;
  label: string;
  owner: string;
  active: boolean;
  is_master: boolean;
}

export interface MatrixRow {
  platform: Platform;
  label: string;
  slot: number;
  slots: number;
  lead_days: number;
}

export interface MatrixCell {
  platform: Platform;
  slot: number;
  language: string;
  planned: boolean;
  document: MatrixDocument | null;
}

export interface MatrixProject extends Project {
  episode_code?: string | null;
  target_week?: string | null;
  target_publish_at?: string | null;
  links: ExternalLink[];
}

export interface MatrixProgress {
  planned: number;
  created: number;
  scheduled: number;
  published: number;
  done_ratio: number;
}

export interface ProjectMatrixResponse {
  enabled: boolean;
  project: MatrixProject;
  columns: MatrixColumn[];
  rows: MatrixRow[];
  cells: MatrixCell[];
  extra_documents: MatrixDocument[];
  progress: MatrixProgress;
}

export interface TemplatePlanItem {
  platform: Platform;
  slot: number;
  language: string;
  title: string;
  is_master: boolean;
}

export interface TemplateSkippedItem {
  platform: Platform;
  slot: number;
  language: string;
  reason: string;
}

export interface ApplyTemplateResponse {
  dry_run: boolean;
  created: number[];
  would_create?: TemplatePlanItem[];
  skipped: TemplateSkippedItem[];
  matrix: ProjectMatrixResponse;
}

export interface ProjectMetaPatch {
  episode_code?: string | null;
  target_week?: string | null;
  target_publish_at?: string | null;
  links?: ExternalLink[] | null;
  folder_id?: string | null;
  folder_order?: number | null;
}

export interface ProjectFolder {
  id: string;
  name: string;
  parent_id: string | null;
  order: number;
}

export interface ProjectFolderTree {
  version: number;
  folders: ProjectFolder[];
}

export interface CompactProject {
  id: number;
  title: string;
  stage: Stage;
  created_at: string | null;
  updated_at: string | null;
  episode_code?: string | null;
  target_week?: string | null;
  target_publish_at?: string | null;
  folder_id?: string | null;
  folder_order?: number | null;
  progress?: ProjectListProgress;
}

export interface DocumentMetaPatch {
  slot_index?: number | null;
  format?: string | null;
  owner?: string | null;
  target_publish_at?: string | null;
  links?: ExternalLink[] | null;
}

export type WeekExceptionKind = 'overdue' | 'due_soon_unscheduled' | 'missing_link' | 'review_pending';

export interface WeekProjectSummary {
  id: number;
  title: string;
  slug: string;
  stage: Stage;
  episode_code?: string | null;
  target_week?: string | null;
  target_publish_at?: string | null;
}

export interface WeekEpisodeItem {
  project: WeekProjectSummary;
  episode_code?: string | null;
  target_publish_at?: string | null;
  progress: MatrixProgress;
}

export interface WeekExceptionDoc {
  id: number;
  project_id: number;
  title: string | null;
  platform: Platform;
  language: string;
  stage: Stage;
  slot_index?: number | null;
  scheduled_at?: string | null;
  target_publish_at?: string | null;
  published_url?: string | null;
}

export interface WeekExceptionItem {
  kind: WeekExceptionKind;
  document: WeekExceptionDoc;
  project: WeekProjectSummary;
  language: string;
  owner: string;
}

export interface EpisodesWeekResponse {
  enabled: boolean;
  week?: string;
  episodes: WeekEpisodeItem[];
  exceptions: WeekExceptionItem[];
}

// ==================== 工作佇列（Work Queue） ====================

export interface WorkQueueItem extends Document {
  project: { id: number; title: string; stage: Stage };
  due_at: string | null;
  review_pending: boolean;
}

export interface WorkQueueQuery {
  language?: string | string[];
  platform?: string | string[];
  stage?: string | string[];
  review_pending?: 0 | 1;
  q?: string;
  from?: string;
  to?: string;
  include_archived?: 0 | 1;
  page?: number;
  per_page?: number;
}

export interface WorkQueueResponse {
  items: WorkQueueItem[];
  pagination: Pagination;
}
