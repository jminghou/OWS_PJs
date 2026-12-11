"""專案資料夾樹管理與批次移動專案 API。"""
from flask import jsonify, request
from sqlalchemy.orm.attributes import flag_modified

from core.backend_engine.factory import db
from packages.studio.api._common import bad_request, studio_read, studio_write, with_session
from packages.studio.blueprint import studio_bp as bp
from packages.studio.models import StudioProject
from packages.studio.project_folders import (
    MAX_ORDER,
    _UNSET,
    check_allowed_keys,
    create_folder_in_tree,
    delete_folder_in_tree,
    folder_ids_set,
    load_tree,
    save_tree,
    update_folder_in_tree,
    validate_base_version,
)


def _parse_json_object():
    raw_text = request.get_data(as_text=True)
    if not raw_text or not raw_text.strip():
        return {}, None
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return None, '請求內容必須為 JSON 物件'
    return data, None


def _max_project_order_in_folder(folder_id, exclude_ids=None) -> int:
    exclude = set(exclude_ids or ())
    max_order = -1
    for p in StudioProject.query.all():
        if p.id in exclude:
            continue
        attrs = p.attributes or {}
        if attrs.get('folder_id') == folder_id:
            o = attrs.get('folder_order')
            if type(o) is int and o > max_order:
                max_order = o
    return max_order


@bp.route('/project-folders', methods=['GET'])
@studio_read
def get_project_folders():
    tree = load_tree()
    return jsonify({'version': tree['version'], 'folders': tree['folders']})


@bp.route('/project-folders', methods=['POST'])
@studio_write
@with_session
def create_project_folder():
    data, p_err = _parse_json_object()
    if p_err:
        return bad_request(p_err)
    k_err = check_allowed_keys(data, ('name', 'parent_id', 'base_version'))
    if k_err:
        return bad_request(k_err)

    tree = load_tree()
    v_err, v_status = validate_base_version(data, tree['version'])
    if v_err:
        return jsonify({'message': v_err, 'version': tree['version']}), v_status

    created, new_tree, err = create_folder_in_tree(
        tree,
        name=data.get('name'),
        parent_id=data.get('parent_id'),
    )
    if err:
        return bad_request(err)

    saved = save_tree(new_tree)
    db.session.commit()
    return jsonify({
        'folder': created,
        'version': saved['version'],
        'folders': saved['folders'],
    }), 201


@bp.route('/project-folders/<string:folder_id>', methods=['PATCH'])
@studio_write
@with_session
def patch_project_folder(folder_id):
    data, p_err = _parse_json_object()
    if p_err:
        return bad_request(p_err)
    k_err = check_allowed_keys(data, ('name', 'parent_id', 'order', 'base_version'))
    if k_err:
        return bad_request(k_err)

    tree = load_tree()
    v_err, v_status = validate_base_version(data, tree['version'])
    if v_err:
        return jsonify({'message': v_err, 'version': tree['version']}), v_status

    updated, new_tree, err, status = update_folder_in_tree(
        tree,
        folder_id,
        name=data['name'] if 'name' in data else _UNSET,
        parent_id=data['parent_id'] if 'parent_id' in data else _UNSET,
        order=data['order'] if 'order' in data else _UNSET,
    )
    if err:
        return bad_request(err, status)

    saved = save_tree(new_tree)
    db.session.commit()
    return jsonify({
        'folder': updated,
        'version': saved['version'],
        'folders': saved['folders'],
    })


@bp.route('/project-folders/<string:folder_id>', methods=['DELETE'])
@studio_write
@with_session
def delete_project_folder(folder_id):
    data, p_err = _parse_json_object()
    if p_err:
        return bad_request(p_err)
    k_err = check_allowed_keys(data, ('base_version',))
    if k_err:
        return bad_request(k_err)

    tree = load_tree()
    v_err, v_status = validate_base_version(data, tree['version'])
    if v_err:
        return jsonify({'message': v_err, 'version': tree['version']}), v_status

    new_parent_id, new_tree, err, status = delete_folder_in_tree(tree, folder_id)
    if err:
        return bad_request(err, status)

    # 找出屬於此資料夾的專案並移至上一層（null = 根目錄／未分類）
    all_projects = StudioProject.query.all()
    in_deleted = [p for p in all_projects if (p.attributes or {}).get('folder_id') == folder_id]
    in_deleted.sort(key=lambda p: (
        (p.attributes or {}).get('folder_order')
        if type((p.attributes or {}).get('folder_order')) is int else MAX_ORDER + 1,
        p.id,
    ))

    next_order = -1
    for p in all_projects:
        attrs = p.attributes or {}
        if attrs.get('folder_id') == new_parent_id:
            o = attrs.get('folder_order')
            if type(o) is int and o > next_order:
                next_order = o

    moved_project_ids = []
    for proj in in_deleted:
        attrs = dict(proj.attributes or {})
        if new_parent_id is None:
            attrs.pop('folder_id', None)
        else:
            attrs['folder_id'] = new_parent_id
        next_order = min(MAX_ORDER, next_order + 1)
        attrs['folder_order'] = next_order
        proj.attributes = attrs
        flag_modified(proj, 'attributes')
        moved_project_ids.append(proj.id)

    saved = save_tree(new_tree)
    db.session.commit()
    return jsonify({
        'version': saved['version'],
        'folders': saved['folders'],
        'moved_project_ids': moved_project_ids,
        'deleted_id': folder_id,
        'new_parent_id': new_parent_id,
    })


@bp.route('/project-folders/move-projects', methods=['POST'])
@studio_write
@with_session
def move_projects_to_folder():
    data, p_err = _parse_json_object()
    if p_err:
        return bad_request(p_err)
    k_err = check_allowed_keys(data, ('project_ids', 'folder_id', 'base_version'))
    if k_err:
        return bad_request(k_err)

    tree = load_tree()
    v_err, v_status = validate_base_version(data, tree['version'])
    if v_err:
        return jsonify({'message': v_err, 'version': tree['version']}), v_status

    raw_ids = data.get('project_ids')
    if not isinstance(raw_ids, list) or not raw_ids:
        return bad_request('project_ids 必須為非空整數陣列')
    unique_ids = []
    seen = set()
    for item in raw_ids:
        if type(item) is not int or item <= 0:
            return bad_request('project_ids 項目必須為正整數')
        if item not in seen:
            seen.add(item)
            unique_ids.append(item)

    if 'folder_id' not in data:
        return bad_request('folder_id 為必填（移至根目錄請傳 null）')
    target_folder_id = data.get('folder_id')
    if target_folder_id is not None:
        if not isinstance(target_folder_id, str) or target_folder_id.strip() not in folder_ids_set(tree):
            return bad_request('指定的資料夾不存在')
        target_folder_id = target_folder_id.strip()

    projects = StudioProject.query.filter(StudioProject.id.in_(unique_ids)).all()
    by_id = {p.id: p for p in projects}
    missing = [pid for pid in unique_ids if pid not in by_id]
    if missing:
        return bad_request(f"找不到指定的專案：{', '.join(str(i) for i in missing)}")

    next_order = _max_project_order_in_folder(target_folder_id, exclude_ids=seen)
    for pid in unique_ids:
        proj = by_id[pid]
        attrs = dict(proj.attributes or {})
        if target_folder_id is None:
            attrs.pop('folder_id', None)
        else:
            attrs['folder_id'] = target_folder_id
        next_order = min(MAX_ORDER, next_order + 1)
        attrs['folder_order'] = next_order
        proj.attributes = attrs
        flag_modified(proj, 'attributes')

    new_tree = {'version': tree['version'] + 1, 'folders': tree['folders']}
    saved = save_tree(new_tree)
    db.session.commit()
    return jsonify({
        'version': saved['version'],
        'folders': saved['folders'],
        'moved_project_ids': unique_ids,
        'folder_id': target_folder_id,
    })
