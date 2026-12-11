"""工作佇列（Work Queue）：跨專案、唯讀的待辦文件清單 API。"""
import math
import re
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple

from flask import jsonify, request
from sqlalchemy import or_

from core.backend_engine.blueprints.api.utils import utc_to_tw
from core.backend_engine.factory import db
from packages.studio.api._common import bad_request, studio_read
from packages.studio.blueprint import studio_bp as bp
from packages.studio.constants import PLATFORMS, STAGES
from packages.studio.episode_matrix import parse_stored_utc_dt
from packages.studio.models import StudioDocument, StudioProject

_DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
DEFAULT_PER_PAGE = 50
MAX_PER_PAGE = 100


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value else None


def _parse_multi(name: str) -> List[str]:
    """支援重複參數 (?x=a&x=b) 與逗號分隔 (?x=a,b)，自動去空白與去重。"""
    values: List[str] = []
    seen = set()
    for raw in request.args.getlist(name):
        for part in raw.split(','):
            cleaned = part.strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                values.append(cleaned)
    return values


def _parse_bool(name: str, default: bool = False) -> bool:
    raw = request.args.get(name)
    if raw is None or raw == '':
        return default
    return str(raw).strip().lower() in ('1', 'true', 'yes')


def _parse_ymd(raw: Optional[str]) -> Tuple[Optional[date], Optional[str]]:
    if not raw or not raw.strip():
        return None, None
    s = raw.strip()
    if not _DATE_RE.match(s):
        return None, f'Invalid date format (expected YYYY-MM-DD): {s}'
    try:
        return date.fromisoformat(s), None
    except ValueError:
        return None, f'Invalid calendar date: {s}'


def _escape_like(value: str) -> str:
    return value.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')


def _effective_stage(
    stage: str,
    content_id: Optional[int],
    scheduled_at: Optional[datetime],
    now_utc: datetime,
) -> str:
    if content_id and stage == 'scheduled' and scheduled_at and scheduled_at <= now_utc:
        return 'published'
    return stage


def _effective_due_dt(
    doc_attrs: Optional[Dict[str, Any]],
    scheduled_at: Optional[datetime],
    project_attrs: Optional[Dict[str, Any]],
) -> Optional[datetime]:
    """有效到期時間（naive UTC）：文件 target_publish_at > scheduled_at > 專案 target_publish_at。"""
    d_attrs = doc_attrs if isinstance(doc_attrs, dict) else {}
    due = parse_stored_utc_dt(d_attrs.get('target_publish_at'))
    if due is not None:
        return due
    due = parse_stored_utc_dt(scheduled_at)
    if due is not None:
        return due
    p_attrs = project_attrs if isinstance(project_attrs, dict) else {}
    return parse_stored_utc_dt(p_attrs.get('target_publish_at'))


def _paginate_list(items: List[dict], page: int, per_page: int) -> Tuple[List[dict], Dict[str, Any]]:
    total = len(items)
    pages = math.ceil(total / per_page) if total > 0 else 0
    start = (page - 1) * per_page
    page_items = items[start:start + per_page]
    return page_items, {
        'page': page,
        'pages': pages,
        'per_page': per_page,
        'total': total,
        'has_next': page < pages,
        'has_prev': page > 1,
    }


@bp.route('/work-queue', methods=['GET'])
@studio_read
def list_work_queue():
    """跨專案唯讀工作佇列，支援多選篩選、關鍵字搜尋、台北時區日期範圍與分頁。"""
    languages = _parse_multi('language')
    platforms = _parse_multi('platform')
    stages = _parse_multi('stage')

    for p in platforms:
        if p not in PLATFORMS:
            return bad_request(f'Invalid platform: {p}')
    for s in stages:
        if s not in STAGES:
            return bad_request(f'Invalid stage: {s}')

    date_from, from_err = _parse_ymd(request.args.get('from'))
    if from_err:
        return bad_request(from_err)
    date_to, to_err = _parse_ymd(request.args.get('to'))
    if to_err:
        return bad_request(to_err)

    review_pending_only = _parse_bool('review_pending', default=False)
    include_archived = _parse_bool('include_archived', default=False)
    q = (request.args.get('q') or '').strip()

    page = request.args.get('page', 1, type=int)
    if page is None or page < 1:
        page = 1
    per_page = request.args.get('per_page', DEFAULT_PER_PAGE, type=int)
    if per_page is None or per_page < 1:
        per_page = DEFAULT_PER_PAGE
    per_page = min(per_page, MAX_PER_PAGE)

    # 單次查詢（不載入 StudioDocument.body，避免 N+1，並相容 PostgreSQL 與 SQLite）
    query = (
        db.session.query(
            StudioDocument.id,
            StudioDocument.project_id,
            StudioDocument.platform,
            StudioDocument.work_id,
            StudioDocument.language,
            StudioDocument.translation_source_id,
            StudioDocument.title,
            StudioDocument.stage,
            StudioDocument.content_id,
            StudioDocument.scheduled_at,
            StudioDocument.published_at,
            StudioDocument.published_url,
            StudioDocument.current_revision_id,
            StudioDocument.attributes,
            StudioDocument.created_at,
            StudioDocument.updated_at,
            StudioProject.id.label('proj_id'),
            StudioProject.title.label('proj_title'),
            StudioProject.stage.label('proj_stage'),
            StudioProject.attributes.label('proj_attributes'),
        )
        .join(StudioProject, StudioProject.id == StudioDocument.project_id)
    )

    if not include_archived:
        query = query.filter(StudioProject.stage != 'archived')
        if 'archived' not in stages:
            query = query.filter(StudioDocument.stage != 'archived')

    if languages:
        query = query.filter(StudioDocument.language.in_(languages))
    if platforms:
        query = query.filter(StudioDocument.platform.in_(platforms))
    if stages:
        sql_stages = set(stages)
        if 'published' in sql_stages:
            # 綁定文章且已逾排程時間的 scheduled 文件會以 published 呈現
            sql_stages.add('scheduled')
        query = query.filter(StudioDocument.stage.in_(sql_stages))
    if q:
        pattern = f'%{_escape_like(q)}%'
        query = query.filter(or_(
            StudioDocument.title.ilike(pattern, escape='\\'),
            StudioProject.title.ilike(pattern, escape='\\'),
        ))

    rows = query.all()
    now_utc = datetime.utcnow()
    stage_set = set(stages) if stages else None
    has_date_filter = date_from is not None or date_to is not None

    matched: List[Dict[str, Any]] = []
    for row in rows:
        eff_stage = _effective_stage(row.stage, row.content_id, row.scheduled_at, now_utc)
        if stage_set is not None and eff_stage not in stage_set:
            continue

        doc_attrs = row.attributes if isinstance(row.attributes, dict) else {}
        review_pending = bool(doc_attrs.get('translation_review_pending'))
        if review_pending_only and not review_pending:
            continue

        due_dt = _effective_due_dt(doc_attrs, row.scheduled_at, row.proj_attributes)
        if has_date_filter:
            if due_dt is None:
                continue
            due_tw_date = utc_to_tw(due_dt).date()
            if date_from is not None and due_tw_date < date_from:
                continue
            if date_to is not None and due_tw_date > date_to:
                continue

        item = {
            'id': row.id,
            'project_id': row.project_id,
            'platform': row.platform,
            'work_id': row.work_id,
            'language': row.language,
            'translation_source_id': row.translation_source_id,
            'title': row.title,
            'stage': eff_stage,
            'content_id': row.content_id,
            'scheduled_at': _iso(row.scheduled_at),
            'published_at': _iso(row.published_at),
            'published_url': row.published_url,
            'current_revision_id': row.current_revision_id,
            'attributes': doc_attrs,
            'created_at': _iso(row.created_at),
            'updated_at': _iso(row.updated_at),
            'project': {
                'id': row.proj_id,
                'title': row.proj_title,
                'stage': row.proj_stage,
            },
            'due_at': _iso(due_dt),
            'review_pending': review_pending,
        }
        matched.append({
            'id': row.id,
            'due_dt': due_dt,
            'updated_dt': row.updated_at,
            'item': item,
        })

    # 排序：due_at 升冪（無到期時間者排最後），其次 updated_at 降冪（id 降冪作穩定平手順序）
    matched.sort(
        key=lambda r: (r['updated_dt'] is not None, r['updated_dt'] or datetime.min, r['id']),
        reverse=True,
    )
    matched.sort(
        key=lambda r: (r['due_dt'] is None, r['due_dt'] or datetime.max),
    )

    ordered_items = [r['item'] for r in matched]
    page_items, pagination = _paginate_list(ordered_items, page, per_page)
    return jsonify({'items': page_items, 'pagination': pagination})
