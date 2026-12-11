"""
專案資料夾樹（Project Folders）：存在 core 的 settings 表（key = studio_project_folders，JSON 物件），
比照 card_kinds.py 與 episode_matrix.py 模式，不新增任何資料表或欄位。

儲存格式：
    {
        "version": 1,
        "folders": [
            {"id": "<uuid4 hex>", "name": "資料夾名稱", "parent_id": null, "order": 0}
        ]
    }

規則：
- id 由伺服器以 uuid4().hex 產生（32 字元，>= 12 字元）。
- name 去除頭尾空白後長度須為 1..60 字元。
- 巢狀深度上限 8 層（根層資料夾深度為 1）。
- 禁止循環（不可將資料夾移至自己或自己的子孫資料夾底下）。
- 刪除資料夾時，其直接子資料夾與所屬專案移至該資料夾的 parent_id（null = 根目錄／未分類）。
- 樂觀並發控制：變更請求可帶 base_version；若提供且不等於目前 version，回傳 409；
  每次成功變更都會將 version 加 1。
"""
import copy
import json
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple
from uuid import uuid4

from core.backend_engine.factory import db
from core.backend_engine.models import Setting

SETTING_KEY = 'studio_project_folders'
MAX_DEPTH = 8
MAX_NAME_LEN = 60
MAX_ORDER = 100000
CONFLICT_MESSAGE = '資料夾已被其他人修改，請重新整理'

_UNSET = object()


def default_tree() -> Dict[str, Any]:
    """尚未建立設定或設定損毀時的空資料夾樹。"""
    return {'version': 0, 'folders': []}


def _normalize_folder(raw: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(raw, dict):
        return None
    fid = raw.get('id')
    if not isinstance(fid, str) or not fid.strip():
        return None
    name = str(raw.get('name') or '').strip()
    if not name:
        return None
    parent_raw = raw.get('parent_id')
    parent_id = parent_raw.strip() if isinstance(parent_raw, str) and parent_raw.strip() else None
    order_raw = raw.get('order', 0)
    order = order_raw if type(order_raw) is int and 0 <= order_raw <= MAX_ORDER else 0
    return {
        'id': fid.strip(),
        'name': name[:MAX_NAME_LEN],
        'parent_id': parent_id,
        'order': order,
    }


def normalize_tree(raw: Any) -> Dict[str, Any]:
    """將儲存的 JSON 正規化為標準結構，避免損毀資料影響系統。"""
    if not isinstance(raw, dict):
        return default_tree()
    ver_raw = raw.get('version', 0)
    version = ver_raw if type(ver_raw) is int and ver_raw >= 0 else 0
    raw_folders = raw.get('folders')
    if not isinstance(raw_folders, list):
        return {'version': version, 'folders': []}

    seen: Set[str] = set()
    folders: List[Dict[str, Any]] = []
    for item in raw_folders:
        norm = _normalize_folder(item)
        if norm is None or norm['id'] in seen:
            continue
        seen.add(norm['id'])
        folders.append(norm)

    # 清除無效的 parent_id（指向不存在的節點或自己）
    for f in folders:
        if f['parent_id'] is not None and (f['parent_id'] not in seen or f['parent_id'] == f['id']):
            f['parent_id'] = None

    folders.sort(key=lambda f: (f['order'], f['id']))
    return {'version': version, 'folders': folders}


def load_tree() -> Dict[str, Any]:
    """從 settings 表載入資料夾樹。"""
    row = Setting.query.filter_by(key=SETTING_KEY).first()
    if not row or not row.value:
        return default_tree()
    try:
        data = json.loads(row.value)
    except (ValueError, TypeError):
        return default_tree()
    return normalize_tree(data)


def save_tree(tree: Dict[str, Any]) -> Dict[str, Any]:
    """將資料夾樹寫入 settings 表（不 commit，由呼叫端統一 commit）。"""
    normalized = normalize_tree(tree)
    value = json.dumps(normalized, ensure_ascii=False)
    row = Setting.query.filter_by(key=SETTING_KEY).first()
    if row:
        row.value = value
    else:
        db.session.add(Setting(
            key=SETTING_KEY,
            value=value,
            data_type='json',
            description='Studio 專案資料夾樹（側欄專案樹管理）',
        ))
    return normalized


def folder_ids_set(tree: Optional[Dict[str, Any]] = None) -> Set[str]:
    """取得目前所有合法資料夾 id 集合。"""
    t = tree if tree is not None else load_tree()
    return {f['id'] for f in t.get('folders', [])}


# =============================================================================
# 驗證與純函式樹操作
# =============================================================================

def check_allowed_keys(data: Any, allowed_keys: Iterable[str]) -> Optional[str]:
    if not isinstance(data, dict):
        return '請求內容必須為 JSON 物件'
    unknown = sorted(set(data.keys()) - set(allowed_keys))
    if unknown:
        return f"不支援的欄位：{', '.join(unknown)}"
    return None


def validate_base_version(data: Dict[str, Any], current_version: int) -> Tuple[Optional[str], int]:
    """驗證樂觀鎖 base_version。回傳 (error_message, http_status)。"""
    if 'base_version' not in data or data['base_version'] is None:
        return None, 200
    bv = data['base_version']
    if type(bv) is not int or bv < 0:
        return 'base_version 必須為非負整數', 422
    if bv != current_version:
        return CONFLICT_MESSAGE, 409
    return None, 200


def validate_folder_name(name: Any) -> Tuple[Optional[str], Optional[str]]:
    if not isinstance(name, str):
        return None, '資料夾名稱必須為字串'
    cleaned = name.strip()
    if not cleaned:
        return None, '資料夾名稱不可為空'
    if len(cleaned) > MAX_NAME_LEN:
        return None, f'資料夾名稱不可超過 {MAX_NAME_LEN} 字元'
    return cleaned, None


def validate_folder_order(order: Any) -> Tuple[Optional[int], Optional[str]]:
    if type(order) is not int or not (0 <= order <= MAX_ORDER):
        return None, f'order 必須為 0 到 {MAX_ORDER} 的整數'
    return order, None


def folder_depth(folder_id: Optional[str], by_id: Dict[str, Dict[str, Any]]) -> int:
    """回傳節點深度：None（根虛擬節點）= 0，根層資料夾 = 1。"""
    depth = 0
    curr = folder_id
    visited: Set[str] = set()
    while curr is not None:
        if curr in visited or curr not in by_id:
            break
        visited.add(curr)
        depth += 1
        curr = by_id[curr].get('parent_id')
    return depth


def descendant_ids(folder_id: str, folders: Sequence[Dict[str, Any]]) -> Set[str]:
    """回傳指定資料夾的所有子孫資料夾 id（不含自身）。"""
    children_map: Dict[Optional[str], List[str]] = {}
    for f in folders:
        children_map.setdefault(f.get('parent_id'), []).append(f['id'])
    result: Set[str] = set()
    stack = list(children_map.get(folder_id, []))
    while stack:
        cid = stack.pop()
        if cid in result:
            continue
        result.add(cid)
        stack.extend(children_map.get(cid, []))
    return result


def subtree_height(folder_id: str, folders: Sequence[Dict[str, Any]]) -> int:
    """回傳指定資料夾的子樹高度：無子資料夾為 0，有一層子資料夾為 1。"""
    children_map: Dict[Optional[str], List[str]] = {}
    for f in folders:
        children_map.setdefault(f.get('parent_id'), []).append(f['id'])

    def _height(fid: str, visited: Set[str]) -> int:
        children = children_map.get(fid, [])
        best = 0
        for cid in children:
            if cid in visited:
                continue
            visited.add(cid)
            best = max(best, 1 + _height(cid, visited))
        return best

    return _height(folder_id, {folder_id})


def create_folder_in_tree(
    tree: Dict[str, Any],
    name: Any,
    parent_id: Any = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]], Optional[str]]:
    """純函式：驗證並新增資料夾。回傳 (created_folder, new_tree, error_message)。"""
    cleaned_name, err = validate_folder_name(name)
    if err:
        return None, None, err

    folders = copy.deepcopy(tree.get('folders', []))
    by_id = {f['id']: f for f in folders}

    resolved_parent: Optional[str] = None
    if parent_id is not None:
        if not isinstance(parent_id, str) or not parent_id.strip():
            return None, None, 'parent_id 必須為有效的資料夾 ID 或 null'
        pid = parent_id.strip()
        if pid not in by_id:
            return None, None, '指定的上層資料夾不存在'
        resolved_parent = pid

    new_depth = folder_depth(resolved_parent, by_id) + 1
    if new_depth > MAX_DEPTH:
        return None, None, f'資料夾巢狀深度不可超過 {MAX_DEPTH} 層'

    siblings = [f for f in folders if f['parent_id'] == resolved_parent]
    next_order = min(MAX_ORDER, max((f['order'] for f in siblings), default=-1) + 1)

    created = {
        'id': uuid4().hex,
        'name': cleaned_name,
        'parent_id': resolved_parent,
        'order': next_order,
    }
    folders.append(created)
    folders.sort(key=lambda f: (f['order'], f['id']))
    new_tree = {'version': int(tree.get('version', 0)) + 1, 'folders': folders}
    return created, new_tree, None


def update_folder_in_tree(
    tree: Dict[str, Any],
    folder_id: str,
    *,
    name: Any = _UNSET,
    parent_id: Any = _UNSET,
    order: Any = _UNSET,
) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]], Optional[str], int]:
    """純函式：重新命名、移動或調整資料夾排序。回傳 (updated, new_tree, error, status)。"""
    folders = copy.deepcopy(tree.get('folders', []))
    by_id = {f['id']: f for f in folders}
    target = by_id.get(folder_id)
    if target is None:
        return None, None, '找不到指定的資料夾', 404

    if name is _UNSET and parent_id is _UNSET and order is _UNSET:
        return None, None, '請至少提供一個要更新的欄位（name、parent_id 或 order）', 422

    if name is not _UNSET:
        cleaned_name, err = validate_folder_name(name)
        if err:
            return None, None, err, 422
        target['name'] = cleaned_name

    parent_changed = False
    if parent_id is not _UNSET:
        if parent_id is None:
            resolved_parent = None
        elif isinstance(parent_id, str) and parent_id.strip():
            pid = parent_id.strip()
            if pid == folder_id:
                return None, None, '不可將資料夾移至自己底下', 422
            if pid not in by_id:
                return None, None, '指定的上層資料夾不存在', 422
            if pid in descendant_ids(folder_id, folders):
                return None, None, '不可將資料夾移至自己的子資料夾底下', 422
            resolved_parent = pid
        else:
            return None, None, 'parent_id 必須為有效的資料夾 ID 或 null', 422

        new_max_depth = folder_depth(resolved_parent, by_id) + 1 + subtree_height(folder_id, folders)
        if new_max_depth > MAX_DEPTH:
            return None, None, f'移動後資料夾巢狀深度將超過上限 {MAX_DEPTH} 層', 422

        if target['parent_id'] != resolved_parent:
            target['parent_id'] = resolved_parent
            parent_changed = True

    if order is not _UNSET:
        validated_order, o_err = validate_folder_order(order)
        if o_err:
            return None, None, o_err, 422
        target['order'] = validated_order
    elif parent_changed:
        new_siblings = [f for f in folders if f['parent_id'] == target['parent_id'] and f['id'] != folder_id]
        target['order'] = min(MAX_ORDER, max((f['order'] for f in new_siblings), default=-1) + 1)

    folders.sort(key=lambda f: (f['order'], f['id']))
    new_tree = {'version': int(tree.get('version', 0)) + 1, 'folders': folders}
    updated = next(f for f in new_tree['folders'] if f['id'] == folder_id)
    return updated, new_tree, None, 200


def delete_folder_in_tree(
    tree: Dict[str, Any],
    folder_id: str,
) -> Tuple[Optional[str], Optional[Dict[str, Any]], Optional[str], int]:
    """純函式：刪除資料夾並將直接子資料夾移至上一層。回傳 (new_parent_id, new_tree, error, status)。"""
    folders = copy.deepcopy(tree.get('folders', []))
    by_id = {f['id']: f for f in folders}
    target = by_id.get(folder_id)
    if target is None:
        return None, None, '找不到指定的資料夾', 404

    parent_id = target['parent_id']
    siblings = [f for f in folders if f['parent_id'] == parent_id and f['id'] != folder_id]
    next_order = max((f['order'] for f in siblings), default=-1) + 1

    children = sorted(
        [f for f in folders if f['parent_id'] == folder_id],
        key=lambda f: (f['order'], f['id']),
    )
    for child in children:
        child['parent_id'] = parent_id
        child['order'] = min(MAX_ORDER, next_order)
        next_order += 1

    remaining = [f for f in folders if f['id'] != folder_id]
    remaining.sort(key=lambda f: (f['order'], f['id']))
    new_tree = {'version': int(tree.get('version', 0)) + 1, 'folders': remaining}
    return parent_id, new_tree, None, 200
