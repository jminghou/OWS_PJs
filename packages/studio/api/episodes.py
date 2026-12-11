"""集數矩陣設定、專案矩陣檢視、批次套用模板、受控中繼資料更新、週次檢視。"""
from datetime import datetime
from uuid import uuid4

from flask import jsonify, request
from sqlalchemy.orm.attributes import flag_modified

from core.backend_engine.blueprints.api.utils import invalidate_public_cache
from core.backend_engine.factory import db
from packages.studio.api._common import (
    bad_request, json_body, parse_dt, studio_read, studio_write, with_session,
)
from packages.studio.api.documents import _document_detail, create_document_record
from packages.studio.api.languages import fingerprint, language_options
from packages.studio.blueprint import studio_bp as bp
from packages.studio.constants import PLATFORMS
from packages.studio.episode_matrix import (
    LINK_STATUSES,
    _matrix_rows_and_columns,
    build_project_matrix,
    compute_doc_exceptions,
    current_iso_week_tw,
    effective_link_types,
    effective_owner,
    effective_stage,
    get_preset,
    has_slot_collision,
    load_config,
    map_documents_to_matrix,
    plan_template_cells,
    project_matches_week,
    save_config,
    validate_config,
    validate_document_meta,
    validate_iso_week,
    validate_project_meta,
)
from packages.studio.models import StudioDocument, StudioProject
from packages.studio.project_folders import folder_ids_set


def _config_payload(cfg: dict) -> dict:
    return {
        'config': cfg,
        'preset': get_preset(),
        'platforms': list(PLATFORMS),
        'link_types': effective_link_types(cfg),
        'link_statuses': list(LINK_STATUSES),
    }


# ==================== 設定 ====================

@bp.route('/episode-matrix/config', methods=['GET'])
@studio_read
def get_episode_matrix_config():
    return jsonify(_config_payload(load_config()))


@bp.route('/episode-matrix/config', methods=['PUT'])
@studio_write
@with_session
def put_episode_matrix_config():
    """驗證並整組儲存集數矩陣設定；移除語言或平台絕不刪除既有文件。"""
    data = json_body()
    if (
        isinstance(data.get('config'), dict)
        and not any(k in data for k in ('enabled', 'languages', 'platforms', 'master_language'))
    ):
        raw = data['config']
    else:
        raw = data

    err = validate_config(raw)
    if err:
        return bad_request(err)

    saved = save_config(raw)
    db.session.commit()
    return jsonify({'message': 'Episode matrix config saved', **_config_payload(saved)})


# ==================== 專案矩陣與模板 ====================

@bp.route('/projects/<int:project_id>/matrix', methods=['GET'])
@studio_read
def get_project_matrix(project_id):
    project = StudioProject.query.get_or_404(project_id)
    cfg = load_config()
    docs = project.documents.all()
    return jsonify(build_project_matrix(project.to_dict(), docs, cfg))


@bp.route('/projects/<int:project_id>/matrix/apply-template', methods=['POST'])
@studio_write
@with_session
def apply_project_matrix_template(project_id):
    """依矩陣設定冪等補齊缺少的草稿文件。

    - 同 (platform, slot) 的所有語言共用母稿文件的 work_id。
    - 非母稿語言比照 languages.py 設定 translation_source_id、source_fingerprint 與 translation_review_pending。
    - blog 僅在 platforms 明確包含 'blog' 時建立母稿語言草稿（重用 create_document_record），絕不批次建立多語 blog 翻譯。
    """
    project = StudioProject.query.get_or_404(project_id)
    cfg = load_config()
    if not cfg.get('enabled'):
        return bad_request('尚未啟用集數矩陣')

    data = json_body()
    languages = data.get('languages')
    platforms = data.get('platforms')
    dry_run = bool(data.get('dry_run', False))

    existing_docs = project.documents.all()
    plan, err = plan_template_cells(
        project.title, existing_docs, cfg, languages=languages, platforms=platforms,
    )
    if err:
        return bad_request(err)

    site_langs = set(language_options()['languages'])
    to_create = []
    skipped = list(plan['skipped'])
    for item in plan['to_create']:
        if item['platform'] == 'blog' and item['language'] not in site_langs:
            skipped.append({
                'platform': item['platform'],
                'slot': item['slot'],
                'language': item['language'],
                'reason': 'skipped_blog_language_not_enabled',
            })
            continue
        to_create.append(item)

    if dry_run:
        return jsonify({
            'dry_run': True,
            'created': [],
            'would_create': to_create,
            'skipped': skipped,
            'matrix': build_project_matrix(project.to_dict(), existing_docs, cfg),
        })

    rows, columns, _ = _matrix_rows_and_columns(cfg)
    placed, _ = map_documents_to_matrix(existing_docs, rows, columns)
    master_lang = cfg.get('master_language', 'zh-TW')

    used_work_langs = {(d.work_id, d.language) for d in existing_docs}
    master_by_row = {}
    work_id_by_row = {}
    for (p_code, slot, lang_code), doc in placed.items():
        row_key = (p_code, slot)
        if lang_code == master_lang:
            master_by_row[row_key] = doc
            work_id_by_row[row_key] = doc.work_id
        elif row_key not in work_id_by_row:
            work_id_by_row[row_key] = doc.work_id

    created_ids = []
    blog_content_created = False

    for item in to_create:
        p_code = item['platform']
        slot = item['slot']
        lang_code = item['language']
        row_key = (p_code, slot)

        work_id = work_id_by_row.get(row_key)
        if work_id is None:
            work_id = str(uuid4())
            work_id_by_row[row_key] = work_id

        if (work_id, lang_code) in used_work_langs:
            skipped.append({
                'platform': p_code,
                'slot': slot,
                'language': lang_code,
                'reason': 'work_language_exists',
            })
            continue

        attrs = {'slot_index': slot}
        translation_source_id = None
        source_fp = None
        if lang_code != master_lang:
            master_doc = master_by_row.get(row_key)
            if master_doc is not None:
                translation_source_id = master_doc.id
                source_fp = fingerprint(master_doc)
                attrs['translation_review_pending'] = True

        doc, content = create_document_record(
            project=project,
            platform=p_code,
            language=lang_code,
            title=item['title'],
            body='',
            stage='write',
            attributes=attrs,
            work_id=work_id,
            translation_source_id=translation_source_id,
            source_fingerprint=source_fp,
        )
        created_ids.append(doc.id)
        used_work_langs.add((work_id, lang_code))
        if lang_code == master_lang:
            master_by_row[row_key] = doc
        if content is not None:
            blog_content_created = True

    db.session.commit()
    if blog_content_created:
        invalidate_public_cache()

    updated_docs = project.documents.all()
    return jsonify({
        'dry_run': False,
        'created': created_ids,
        'skipped': skipped,
        'matrix': build_project_matrix(project.to_dict(), updated_docs, cfg),
    })


# ==================== 受控中繼資料（白名單 PATCH） ====================

@bp.route('/projects/<int:project_id>/meta', methods=['PATCH'])
@studio_write
@with_session
def patch_project_meta(project_id):
    project = StudioProject.query.get_or_404(project_id)
    data = json_body()
    if 'meta' not in data:
        return bad_request('meta 欄位為必填')
    cfg = load_config()
    meta = data.get('meta')
    valid_folders = folder_ids_set() if isinstance(meta, dict) and 'folder_id' in meta else None
    new_attrs, err = validate_project_meta(
        meta, project.attributes, cfg, parse_dt_fn=parse_dt, valid_folder_ids=valid_folders,
    )
    if err:
        return bad_request(err)
    project.attributes = new_attrs
    flag_modified(project, 'attributes')
    db.session.commit()
    return jsonify({'message': 'Project metadata updated', 'project': project.to_dict()})


@bp.route('/documents/<int:document_id>/meta', methods=['PATCH'])
@studio_write
@with_session
def patch_document_meta(document_id):
    document = StudioDocument.query.get_or_404(document_id)
    data = json_body()
    if 'meta' not in data:
        return bad_request('meta 欄位為必填')
    meta = data.get('meta')
    cfg = load_config()
    new_attrs, err = validate_document_meta(
        meta, document.attributes, cfg, parse_dt_fn=parse_dt,
    )
    if err:
        return bad_request(err)

    if isinstance(meta, dict) and 'slot_index' in meta and meta['slot_index'] is not None:
        siblings = StudioDocument.query.filter_by(
            project_id=document.project_id,
            platform=document.platform,
            language=document.language,
        ).all()
        if has_slot_collision(
            document.id, document.platform, document.language, meta['slot_index'], siblings,
        ):
            return bad_request('同一專案、平台與語言下此槽位已有其他文件', 409)

    document.attributes = new_attrs
    flag_modified(document, 'attributes')
    db.session.commit()
    return jsonify({'message': 'Document metadata updated', 'document': _document_detail(document)})


# ==================== 週次檢視（今天頁） ====================

_EXCEPTION_ORDER = {
    'overdue': 0,
    'due_soon_unscheduled': 1,
    'missing_link': 2,
    'review_pending': 3,
}


@bp.route('/episodes/week', methods=['GET'])
@studio_read
def episodes_week():
    cfg = load_config()
    if not cfg.get('enabled'):
        return jsonify({'enabled': False, 'episodes': [], 'exceptions': []})

    week_param = (request.args.get('week') or '').strip()
    if week_param:
        w_err = validate_iso_week(week_param)
        if w_err:
            return bad_request(w_err)
        week_str = week_param
    else:
        week_str = current_iso_week_tw()

    owner_filter = (request.args.get('owner') or '').strip()
    lang_filter = (request.args.get('language') or '').strip()

    projects = StudioProject.query.filter(StudioProject.stage != 'archived').all()
    matched = [p for p in projects if project_matches_week(p.attributes, week_str)]
    matched.sort(key=lambda p: (
        (p.attributes or {}).get('target_publish_at') or '',
        (p.attributes or {}).get('episode_code') or '',
        p.id,
    ))

    matched_ids = [p.id for p in matched]
    all_docs = (
        StudioDocument.query.filter(StudioDocument.project_id.in_(matched_ids)).all()
        if matched_ids else []
    )
    docs_by_project = {pid: [] for pid in matched_ids}
    for d in all_docs:
        docs_by_project[d.project_id].append(d)

    now_utc = datetime.utcnow()
    episodes = []
    exceptions = []

    for project in matched:
        p_attrs = project.attributes or {}
        p_docs = docs_by_project[project.id]
        matrix = build_project_matrix(project.to_dict(), p_docs, cfg, now_utc=now_utc)
        project_summary = {
            'id': project.id,
            'title': project.title,
            'slug': project.slug,
            'stage': project.stage,
            'episode_code': p_attrs.get('episode_code'),
            'target_week': p_attrs.get('target_week'),
            'target_publish_at': p_attrs.get('target_publish_at'),
        }
        episodes.append({
            'project': project_summary,
            'episode_code': p_attrs.get('episode_code'),
            'target_publish_at': p_attrs.get('target_publish_at'),
            'progress': matrix['progress'],
        })

        project_links = p_attrs.get('links') or []
        for doc in p_docs:
            if lang_filter and doc.language != lang_filter:
                continue
            eff_owner = effective_owner(cfg, doc.attributes, doc.language)
            if owner_filter and eff_owner.lower() != owner_filter.lower():
                continue

            kinds = compute_doc_exceptions(doc, project_links, now_utc=now_utc)
            if not kinds:
                continue

            d_attrs = doc.attributes or {}
            doc_summary = {
                'id': doc.id,
                'project_id': doc.project_id,
                'title': doc.title,
                'platform': doc.platform,
                'language': doc.language,
                'stage': effective_stage(doc, now_utc),
                'slot_index': d_attrs.get('slot_index'),
                'scheduled_at': doc.scheduled_at.isoformat() if doc.scheduled_at else None,
                'target_publish_at': d_attrs.get('target_publish_at'),
                'published_url': doc.published_url,
            }
            for kind in kinds:
                exceptions.append({
                    'kind': kind,
                    'document': doc_summary,
                    'project': project_summary,
                    'language': doc.language,
                    'owner': eff_owner,
                })

    exceptions.sort(key=lambda e: (
        _EXCEPTION_ORDER.get(e['kind'], 99),
        e['project']['id'],
        e['document']['id'],
    ))

    return jsonify({
        'enabled': True,
        'week': week_str,
        'episodes': episodes,
        'exceptions': exceptions,
    })
