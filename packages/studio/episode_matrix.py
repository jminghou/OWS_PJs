"""
集數矩陣（Episode Matrix）：設定、驗證、連結與受控中繼資料、矩陣組裝、模板規劃、週次與異常計算。

設定存在 core 的 settings 表（key = studio_episode_matrix，JSON 物件），比照 card_kinds.py 模式。
沒有設定、設定格式不合法、或 enabled 為 False 時，所有既有 Studio API 與行為保持不變。
"""
import copy
import hashlib
import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple
from urllib.parse import urlparse
from uuid import uuid4

import pytz

from core.backend_engine.blueprints.api.utils import TAIWAN_TZ, parse_tw_datetime, utc_to_tw
from core.backend_engine.factory import db
from core.backend_engine.models import Setting
from packages.studio.constants import PLATFORMS

SETTING_KEY = 'studio_episode_matrix'

DEFAULT_EPISODE_CODE_FORMAT = 'EP{year}-W{week:02d}-{seq:02d}'

DEFAULT_LINK_TYPES: Tuple[str, ...] = (
    'podcast_host',
    'youtube',
    'drive',
    'audio_master',
    'video_master',
    'other',
)

LINK_STATUSES: Tuple[str, ...] = ('draft', 'ready', 'published', 'broken')

MAX_SLOTS = 5
MAX_LINKS = 50

PROJECT_META_KEYS: Tuple[str, ...] = (
    'episode_code', 'target_week', 'target_publish_at', 'links', 'folder_id', 'folder_order',
)
DOCUMENT_META_KEYS: Tuple[str, ...] = ('slot_index', 'format', 'owner', 'target_publish_at', 'links')

_LANG_CODE_RE = re.compile(r'^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$')
_LINK_TYPE_RE = re.compile(r'^[a-z][a-z0-9_]{0,29}$')
_WEEK_RE = re.compile(r'^(\d{4})-W(\d{2})$')

_NON_MASTER_PLATFORMS = ['blog', 'youtube', 'facebook', 'instagram', 'threads', 'newsletter']

# 週更 Podcast 多語範本；不會自動套用，僅透過設定 API 供後台一鍵載入後儲存啟用。
PODCAST_WEEKLY_PRESET: Dict[str, Any] = {
    'enabled': True,
    'master_language': 'zh-TW',
    'episode_code_format': DEFAULT_EPISODE_CODE_FORMAT,
    'languages': [
        {'code': 'zh-TW', 'label': '繁中', 'owner': '', 'active': True},
        {'code': 'zh-CN', 'label': '簡中', 'owner': '', 'active': True},
        {'code': 'en',    'label': '英文', 'owner': '', 'active': True},
        {'code': 'ja',    'label': '日文', 'owner': '', 'active': True},
        {'code': 'ko',    'label': '韓文', 'owner': '', 'active': True},
        {'code': 'es',    'label': '西班牙文', 'owner': '', 'active': True},
        {'code': 'nb',    'label': '挪威文', 'owner': '', 'active': True},
        {'code': 'fr',    'label': '法文', 'owner': '', 'active': True},
        {'code': 'de',    'label': '德文', 'owner': '', 'active': True},
        {'code': 'ru',    'label': '俄文', 'owner': '', 'active': True},
        {'code': 'vi',    'label': '越南文', 'owner': '', 'active': True},
    ],
    'platforms': [
        {'code': 'blog',       'label': '部落格',   'slots': 1, 'lead_days': 0},
        {'code': 'podcast',    'label': 'Podcast',  'slots': 1, 'lead_days': 0},
        {'code': 'youtube',    'label': 'YouTube',  'slots': 1, 'lead_days': 0},
        {'code': 'facebook',   'label': 'Facebook', 'slots': 3, 'lead_days': 0},
        {'code': 'instagram',  'label': 'Instagram', 'slots': 3, 'lead_days': 0},
        {'code': 'threads',    'label': 'Threads',  'slots': 3, 'lead_days': 0},
        {'code': 'newsletter', 'label': '電子報',   'slots': 1, 'lead_days': 0},
    ],
    'language_platforms': {
        'zh-TW': ['blog', 'podcast', 'youtube', 'facebook', 'instagram', 'threads', 'newsletter'],
        'zh-CN': list(_NON_MASTER_PLATFORMS),
        'en':    list(_NON_MASTER_PLATFORMS),
        'ja':    list(_NON_MASTER_PLATFORMS),
        'ko':    list(_NON_MASTER_PLATFORMS),
        'es':    list(_NON_MASTER_PLATFORMS),
        'nb':    list(_NON_MASTER_PLATFORMS),
        'fr':    list(_NON_MASTER_PLATFORMS),
        'de':    list(_NON_MASTER_PLATFORMS),
        'ru':    list(_NON_MASTER_PLATFORMS),
        'vi':    list(_NON_MASTER_PLATFORMS),
    },
    'link_types': list(DEFAULT_LINK_TYPES),
}


def default_disabled_config() -> Dict[str, Any]:
    """未設定或設定損毀時的停用預設值。"""
    return {
        'enabled': False,
        'master_language': 'zh-TW',
        'episode_code_format': DEFAULT_EPISODE_CODE_FORMAT,
        'languages': [],
        'platforms': [],
        'language_platforms': {},
        'link_types': list(DEFAULT_LINK_TYPES),
    }


def get_preset() -> Dict[str, Any]:
    return copy.deepcopy(PODCAST_WEEKLY_PRESET)


def _normalize_language(item: Dict[str, Any]) -> Dict[str, Any]:
    return {
        'code': str(item.get('code', '')).strip(),
        'label': str(item.get('label', '')).strip(),
        'owner': str(item.get('owner') or '').strip(),
        'active': bool(item.get('active', True)),
    }


def _normalize_platform(item: Dict[str, Any]) -> Dict[str, Any]:
    slots_raw = item.get('slots', 1)
    lead_raw = item.get('lead_days', 0)
    slots = slots_raw if type(slots_raw) is int else 1
    lead_days = lead_raw if type(lead_raw) is int else 0
    return {
        'code': str(item.get('code', '')).strip(),
        'label': str(item.get('label', '')).strip(),
        'slots': slots,
        'lead_days': lead_days,
    }


def normalize_config(raw: Any) -> Dict[str, Any]:
    """將設定 dict 正規化為標準結構；輸入非 dict 時回傳停用預設值。"""
    if not isinstance(raw, dict):
        return default_disabled_config()

    enabled = bool(raw.get('enabled', False))
    master_language = str(raw.get('master_language') or 'zh-TW').strip() or 'zh-TW'
    if 'episode_code_format' in raw and raw['episode_code_format'] is not None:
        code_fmt = str(raw['episode_code_format']).strip()
    else:
        code_fmt = DEFAULT_EPISODE_CODE_FORMAT

    raw_langs = raw.get('languages')
    languages = [
        _normalize_language(item)
        for item in (raw_langs if isinstance(raw_langs, list) else [])
        if isinstance(item, dict) and str(item.get('code', '')).strip()
    ]

    raw_platforms = raw.get('platforms')
    platforms = [
        _normalize_platform(item)
        for item in (raw_platforms if isinstance(raw_platforms, list) else [])
        if isinstance(item, dict) and str(item.get('code', '')).strip()
    ]

    raw_lp = raw.get('language_platforms')
    language_platforms: Dict[str, List[str]] = {}
    if isinstance(raw_lp, dict):
        for lang_code, p_list in raw_lp.items():
            if not isinstance(lang_code, str) or not isinstance(p_list, list):
                continue
            key = lang_code.strip()
            if not key:
                continue
            cleaned = list(dict.fromkeys(str(p).strip() for p in p_list if isinstance(p, str) and p.strip()))
            language_platforms[key] = cleaned

    raw_lt = raw.get('link_types')
    if isinstance(raw_lt, list) and raw_lt:
        link_types = list(dict.fromkeys(str(t).strip() for t in raw_lt if isinstance(t, str) and t.strip()))
        if not link_types:
            link_types = list(DEFAULT_LINK_TYPES)
    else:
        link_types = list(DEFAULT_LINK_TYPES)

    return {
        'enabled': enabled,
        'master_language': master_language,
        'episode_code_format': code_fmt,
        'languages': languages,
        'platforms': platforms,
        'language_platforms': language_platforms,
        'link_types': link_types,
    }


def validate_config(raw: Any) -> Optional[str]:
    """驗證集數矩陣設定；合法回傳 None，否則回傳繁體中文錯誤訊息。"""
    if not isinstance(raw, dict):
        return '設定必須是 JSON 物件'

    enabled = raw.get('enabled', False)
    if not isinstance(enabled, bool):
        return 'enabled 必須為布林值'

    if 'episode_code_format' in raw and raw['episode_code_format'] is not None:
        if not isinstance(raw['episode_code_format'], str):
            return 'episode_code_format 必須為字串'
        if len(raw['episode_code_format'].strip()) > 60:
            return 'episode_code_format 不可超過 60 字元'

    raw_langs = raw.get('languages', [])
    if not isinstance(raw_langs, list):
        return 'languages 必須為陣列'

    lang_codes: List[str] = []
    lang_active: Dict[str, bool] = {}
    for item in raw_langs:
        if not isinstance(item, dict):
            return '語言項目格式不正確'
        code_val = item.get('code')
        if not isinstance(code_val, str):
            return '語言代碼必須為字串'
        code = code_val.strip()
        if not code or len(code) > 10 or not _LANG_CODE_RE.match(code):
            return f'語言代碼「{code}」不合法：限 10 字元內，格式如 zh-TW、en、ja'
        if code in lang_active:
            return f'語言代碼「{code}」重複'
        label_val = item.get('label')
        if not isinstance(label_val, str) or not label_val.strip():
            return f'語言「{code}」缺少顯示名稱'
        if len(label_val.strip()) > 30:
            return f'語言「{code}」顯示名稱太長（最多 30 字）'
        owner_val = item.get('owner', '')
        if owner_val is not None and not isinstance(owner_val, str):
            return f'語言「{code}」的負責人必須為字串'
        if owner_val and len(owner_val.strip()) > 60:
            return f'語言「{code}」的負責人名稱太長（最多 60 字）'
        active_val = item.get('active', True)
        if not isinstance(active_val, bool):
            return f'語言「{code}」的 active 必須為布林值'
        lang_codes.append(code)
        lang_active[code] = active_val

    raw_platforms = raw.get('platforms', [])
    if not isinstance(raw_platforms, list):
        return 'platforms 必須為陣列'

    platform_codes: List[str] = []
    seen_platforms = set()
    for item in raw_platforms:
        if not isinstance(item, dict):
            return '平台項目格式不正確'
        code_val = item.get('code')
        if not isinstance(code_val, str):
            return '平台代碼必須為字串'
        code = code_val.strip()
        if code not in PLATFORMS:
            return f'平台代碼「{code}」不在允許清單內'
        if code in seen_platforms:
            return f'平台代碼「{code}」重複'
        label_val = item.get('label')
        if not isinstance(label_val, str) or not label_val.strip():
            return f'平台「{code}」缺少顯示名稱'
        if len(label_val.strip()) > 30:
            return f'平台「{code}」顯示名稱太長（最多 30 字）'
        slots_val = item.get('slots', 1)
        if type(slots_val) is not int or not (1 <= slots_val <= MAX_SLOTS):
            return f'平台「{code}」的 slots 必須為 1 到 {MAX_SLOTS} 的整數'
        lead_val = item.get('lead_days', 0)
        if type(lead_val) is not int or not (-365 <= lead_val <= 365):
            return f'平台「{code}」的 lead_days 必須為 -365 到 365 的整數'
        seen_platforms.add(code)
        platform_codes.append(code)

    if enabled:
        if not lang_codes:
            return '啟用集數矩陣時至少需要設定一種語言'
        if not any(lang_active.values()):
            return '啟用集數矩陣時至少需要一種啟用中的語言'
        if not platform_codes:
            return '啟用集數矩陣時至少需要設定一個平台'

    master_val = raw.get('master_language')
    if master_val is not None and not isinstance(master_val, str):
        return 'master_language 必須為字串'
    master_language = (master_val or '').strip() if isinstance(master_val, str) else ''

    if enabled or lang_codes:
        if not master_language or master_language not in lang_active:
            return f'母稿語言「{master_language}」必須在已設定的語言清單內'
        if enabled and not lang_active[master_language]:
            return f'母稿語言「{master_language}」必須為啟用狀態'

    raw_lp = raw.get('language_platforms')
    if raw_lp is not None:
        if not isinstance(raw_lp, dict):
            return 'language_platforms 必須為物件'
        for lang_code, p_list in raw_lp.items():
            if not isinstance(lang_code, str) or lang_code.strip() not in lang_active:
                return f'language_platforms 包含未設定的語言「{lang_code}」'
            if not isinstance(p_list, list):
                return f'語言「{lang_code}」的平台清單必須為陣列'
            for p_code in p_list:
                if not isinstance(p_code, str) or p_code.strip() not in seen_platforms:
                    return f'語言「{lang_code}」包含未設定的平台「{p_code}」'

    raw_lt = raw.get('link_types')
    if raw_lt is not None:
        if not isinstance(raw_lt, list) or not raw_lt:
            return 'link_types 必須為非空陣列'
        seen_lt = set()
        for item in raw_lt:
            if not isinstance(item, str):
                return 'link_types 項目必須為字串'
            code = item.strip()
            if not _LINK_TYPE_RE.match(code):
                return f'連結類型「{code}」不合法：小寫英文開頭，限英數與底線，最多 30 字元'
            if code in seen_lt:
                return f'連結類型「{code}」重複'
            seen_lt.add(code)

    return None


assert validate_config(PODCAST_WEEKLY_PRESET) is None


def load_config() -> Dict[str, Any]:
    """從 settings 表載入集數矩陣設定；缺失或損毀時回傳停用預設值。"""
    row = Setting.query.filter_by(key=SETTING_KEY).first()
    if not row or not row.value:
        return default_disabled_config()
    try:
        data = json.loads(row.value)
    except (ValueError, TypeError):
        return default_disabled_config()
    if not isinstance(data, dict):
        return default_disabled_config()
    return normalize_config(data)


def save_config(raw: Dict[str, Any]) -> Dict[str, Any]:
    """正規化並寫入 settings 表（不 commit，由呼叫端統一 commit）。"""
    cfg = normalize_config(raw)
    value = json.dumps(cfg, ensure_ascii=False)
    row = Setting.query.filter_by(key=SETTING_KEY).first()
    if row:
        row.value = value
    else:
        db.session.add(Setting(
            key=SETTING_KEY,
            value=value,
            data_type='json',
            description='Studio 集數矩陣設定（後台管理）',
        ))
    return cfg


def is_enabled(cfg: Optional[Dict[str, Any]] = None) -> bool:
    return bool((cfg if cfg is not None else load_config()).get('enabled'))


def active_languages(cfg: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [lang for lang in (cfg.get('languages') or []) if lang.get('active', True)]


def active_language_codes(cfg: Dict[str, Any]) -> List[str]:
    return [lang['code'] for lang in active_languages(cfg)]


def configured_language_codes(cfg: Dict[str, Any]) -> List[str]:
    return [lang['code'] for lang in (cfg.get('languages') or [])]


def platforms_for_language(cfg: Dict[str, Any], lang_code: str) -> List[str]:
    """某語言啟用的平台清單；language_platforms 未指定時預設全部已設定平台。"""
    lp = cfg.get('language_platforms') or {}
    if lang_code in lp:
        return list(lp[lang_code])
    return [p['code'] for p in (cfg.get('platforms') or [])]


def effective_link_types(cfg: Dict[str, Any]) -> List[str]:
    lt = cfg.get('link_types')
    return list(lt) if isinstance(lt, list) and lt else list(DEFAULT_LINK_TYPES)


def effective_owner(cfg: Dict[str, Any], doc_attrs: Optional[Dict[str, Any]], lang_code: str) -> str:
    """文件有效負責人：文件 attributes.owner 覆寫，否則取設定中該語言的 owner。"""
    override = (doc_attrs or {}).get('owner')
    if isinstance(override, str) and override.strip():
        return override.strip()
    for lang in cfg.get('languages') or []:
        if lang.get('code') == lang_code:
            return (lang.get('owner') or '').strip()
    return ''


# =============================================================================
# 時間與 ISO 週次工具（台灣時區 Asia/Taipei）
# =============================================================================

def validate_iso_week(week_str: Any) -> Optional[str]:
    """驗證 ISO 週次字串 'YYYY-Www'；合法回傳 None，否則回傳錯誤訊息。"""
    if not isinstance(week_str, str):
        return 'target_week 必須為字串（格式 YYYY-Www）'
    s = week_str.strip()
    m = _WEEK_RE.match(s)
    if not m:
        return f'週次「{s}」格式不正確，請使用 YYYY-Www（例如 2026-W15）'
    year, week = int(m.group(1)), int(m.group(2))
    try:
        date.fromisocalendar(year, week, 1)
    except ValueError:
        return f'週次「{s}」不是有效的 ISO 週次'
    return None


def current_iso_week_tw(now_tw_dt: Optional[datetime] = None) -> str:
    dt = now_tw_dt if now_tw_dt is not None else datetime.now(TAIWAN_TZ)
    if dt.tzinfo is None:
        dt = utc_to_tw(dt)
    else:
        dt = dt.astimezone(TAIWAN_TZ)
    iso = dt.isocalendar()
    return f'{iso[0]:04d}-W{iso[1]:02d}'


def parse_stored_utc_dt(value: Any) -> Optional[datetime]:
    """解析已儲存的 naive UTC ISO 時間字串（或 datetime 物件）。"""
    if value is None:
        return None
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            return value.astimezone(pytz.utc).replace(tzinfo=None)
        return value
    if not isinstance(value, str):
        return None
    s = value.strip()
    if not s:
        return None
    try:
        if s.endswith('Z'):
            dt = datetime.fromisoformat(s[:-1] + '+00:00')
        else:
            dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(pytz.utc).replace(tzinfo=None)
    return dt


def iso_week_of_utc_dt_tw(utc_dt: datetime) -> str:
    tw_dt = utc_to_tw(utc_dt)
    iso = tw_dt.isocalendar()
    return f'{iso[0]:04d}-W{iso[1]:02d}'


def project_matches_week(project_attrs: Optional[Dict[str, Any]], week_str: str) -> bool:
    """專案是否屬於指定週次：有 target_week 時直接比對，否則依 target_publish_at（台灣時區週次）。"""
    attrs = project_attrs or {}
    target_week = attrs.get('target_week')
    if isinstance(target_week, str) and target_week.strip():
        return target_week.strip() == week_str
    target_dt = parse_stored_utc_dt(attrs.get('target_publish_at'))
    if target_dt is not None:
        return iso_week_of_utc_dt_tw(target_dt) == week_str
    return False


# =============================================================================
# 連結驗證與正規化
# =============================================================================

def validate_url(url: Any) -> Optional[str]:
    """檢查外部連結 URL：僅允許 http/https 且需有主機名稱，最長 500 字元。"""
    if not isinstance(url, str):
        return '連結網址必須為字串'
    s = url.strip()
    if not s:
        return '連結網址不可為空'
    if len(s) > 500:
        return '連結網址不可超過 500 字元'
    if any(ch.isspace() or ord(ch) < 32 for ch in s):
        return '連結網址不可包含空白或控制字元'
    parsed = urlparse(s)
    if parsed.scheme.lower() not in ('http', 'https') or not parsed.netloc:
        return '連結網址必須為有效的 http 或 https 網址'
    return None


def validate_and_normalize_links(
    raw_links: Any,
    existing_links: Optional[Sequence[Dict[str, Any]]],
    cfg: Dict[str, Any],
    now_iso: Optional[str] = None,
) -> Tuple[Optional[List[Dict[str, Any]]], Optional[str]]:
    """驗證並正規化 attributes.links 清單。回傳 (normalized_links, error_message)。"""
    if not isinstance(raw_links, list):
        return None, 'links 必須為陣列'
    if len(raw_links) > MAX_LINKS:
        return None, f'最多只能儲存 {MAX_LINKS} 個連結'

    allowed_types = set(effective_link_types(cfg))
    configured_langs = set(configured_language_codes(cfg))
    existing_by_id = {
        str(item['id']): item
        for item in (existing_links or [])
        if isinstance(item, dict) and item.get('id')
    }
    ts = now_iso or datetime.utcnow().isoformat()
    seen_ids = set()
    result: List[Dict[str, Any]] = []

    for idx, item in enumerate(raw_links, start=1):
        if not isinstance(item, dict):
            return None, f'第 {idx} 筆連結格式不正確'

        raw_id = item.get('id')
        if raw_id is None or (isinstance(raw_id, str) and not raw_id.strip()):
            link_id = uuid4().hex
        elif isinstance(raw_id, str) and len(raw_id.strip()) <= 64:
            link_id = raw_id.strip()
        else:
            return None, f'第 {idx} 筆連結的 id 不合法'
        if link_id in seen_ids:
            return None, f'連結 id「{link_id}」重複'
        seen_ids.add(link_id)

        link_type = item.get('type')
        if not isinstance(link_type, str) or link_type.strip() not in allowed_types:
            return None, f'第 {idx} 筆連結的類型「{link_type}」不在允許清單內'
        link_type = link_type.strip()

        label = item.get('label', '')
        if label is None:
            label = ''
        if not isinstance(label, str):
            return None, f'第 {idx} 筆連結的標籤必須為字串'
        label = label.strip()
        if len(label) > 60:
            return None, f'第 {idx} 筆連結的標籤不可超過 60 字元'

        url_err = validate_url(item.get('url'))
        if url_err:
            return None, f'第 {idx} 筆{url_err}'
        url = item['url'].strip()

        lang = item.get('language', 'all')
        if not isinstance(lang, str) or not lang.strip():
            return None, f'第 {idx} 筆連結缺少語言設定'
        lang = lang.strip()
        if lang != 'all':
            if configured_langs:
                if lang not in configured_langs:
                    return None, f'第 {idx} 筆連結的語言「{lang}」不在已設定的語言清單內'
            else:
                if len(lang) > 10 or not _LANG_CODE_RE.match(lang):
                    return None, f'第 {idx} 筆連結的語言「{lang}」格式不合法'

        status = item.get('status', 'draft')
        if not isinstance(status, str) or status.strip() not in LINK_STATUSES:
            return None, f'第 {idx} 筆連結的狀態「{status}」不合法'
        status = status.strip()

        note = item.get('note', '')
        if note is None:
            note = ''
        if not isinstance(note, str):
            return None, f'第 {idx} 筆連結的備註必須為字串'
        note = note.strip()
        if len(note) > 200:
            return None, f'第 {idx} 筆連結的備註不可超過 200 字元'

        prev = existing_by_id.get(link_id)
        changed = (
            prev is None
            or prev.get('type') != link_type
            or prev.get('label', '') != label
            or prev.get('url') != url
            or prev.get('language') != lang
            or prev.get('status') != status
            or prev.get('note', '') != note
            or not prev.get('updated_at')
        )
        updated_at = ts if changed else prev['updated_at']

        result.append({
            'id': link_id,
            'type': link_type,
            'label': label,
            'url': url,
            'language': lang,
            'status': status,
            'note': note,
            'updated_at': updated_at,
        })

    return result, None


# =============================================================================
# 受控中繼資料白名單驗證（PATCH /projects/<id>/meta、PATCH /documents/<id>/meta）
# =============================================================================

def _check_whitelist(meta: Any, allowed_keys: Sequence[str]) -> Optional[str]:
    if not isinstance(meta, dict):
        return 'meta 必須為 JSON 物件'
    unknown = sorted(set(meta.keys()) - set(allowed_keys))
    if unknown:
        return f"不支援的中繼資料欄位：{', '.join(unknown)}"
    return None


def validate_project_meta(
    meta: Any,
    existing_attrs: Optional[Dict[str, Any]],
    cfg: Dict[str, Any],
    parse_dt_fn: Callable[[Any], Optional[datetime]] = parse_tw_datetime,
    now_iso: Optional[str] = None,
    valid_folder_ids: Optional[Iterable[str]] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """驗證並合併專案 meta 白名單欄位，回傳 (new_attributes, error_message)。"""
    err = _check_whitelist(meta, PROJECT_META_KEYS)
    if err:
        return None, err

    folder_set = set(valid_folder_ids) if valid_folder_ids is not None else set()
    attrs = dict(existing_attrs or {})
    for key, value in meta.items():
        if value is None:
            attrs.pop(key, None)
            continue
        if key == 'episode_code':
            if not isinstance(value, str):
                return None, 'episode_code 必須為字串'
            code = value.strip()
            if len(code) > 40:
                return None, 'episode_code 不可超過 40 字元'
            attrs['episode_code'] = code
        elif key == 'target_week':
            w_err = validate_iso_week(value)
            if w_err:
                return None, w_err
            attrs['target_week'] = value.strip()
        elif key == 'target_publish_at':
            if not isinstance(value, str) or not value.strip():
                return None, 'target_publish_at 必須為有效的日期時間字串'
            dt = parse_dt_fn(value.strip())
            if dt is None:
                return None, 'target_publish_at 日期時間格式不正確'
            attrs['target_publish_at'] = dt.isoformat()
        elif key == 'links':
            links, l_err = validate_and_normalize_links(
                value, attrs.get('links') or [], cfg, now_iso=now_iso,
            )
            if l_err:
                return None, l_err
            attrs['links'] = links
        elif key == 'folder_id':
            if not isinstance(value, str) or not value.strip() or value.strip() not in folder_set:
                return None, '指定的資料夾不存在'
            attrs['folder_id'] = value.strip()
        elif key == 'folder_order':
            if type(value) is not int or not (0 <= value <= 100000):
                return None, 'folder_order 必須為 0 到 100000 的整數'
            attrs['folder_order'] = value

    return attrs, None


def validate_document_meta(
    meta: Any,
    existing_attrs: Optional[Dict[str, Any]],
    cfg: Dict[str, Any],
    parse_dt_fn: Callable[[Any], Optional[datetime]] = parse_tw_datetime,
    now_iso: Optional[str] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """驗證並合併文件中繼資料白名單欄位，回傳 (new_attributes, error_message)。"""
    err = _check_whitelist(meta, DOCUMENT_META_KEYS)
    if err:
        return None, err

    attrs = dict(existing_attrs or {})
    for key, value in meta.items():
        if value is None:
            attrs.pop(key, None)
            continue
        if key == 'slot_index':
            if type(value) is not int or not (1 <= value <= MAX_SLOTS):
                return None, f'slot_index 必須為 1 到 {MAX_SLOTS} 的整數'
            attrs['slot_index'] = value
        elif key == 'format':
            if not isinstance(value, str):
                return None, 'format 必須為字串'
            fmt = value.strip()
            if len(fmt) > 30:
                return None, 'format 不可超過 30 字元'
            attrs['format'] = fmt
        elif key == 'owner':
            if not isinstance(value, str):
                return None, 'owner 必須為字串'
            owner = value.strip()
            if len(owner) > 60:
                return None, 'owner 不可超過 60 字元'
            attrs['owner'] = owner
        elif key == 'target_publish_at':
            if not isinstance(value, str) or not value.strip():
                return None, 'target_publish_at 必須為有效的日期時間字串'
            dt = parse_dt_fn(value.strip())
            if dt is None:
                return None, 'target_publish_at 日期時間格式不正確'
            attrs['target_publish_at'] = dt.isoformat()
        elif key == 'links':
            links, l_err = validate_and_normalize_links(
                value, attrs.get('links') or [], cfg, now_iso=now_iso,
            )
            if l_err:
                return None, l_err
            attrs['links'] = links

    return attrs, None


def has_slot_collision(
    doc_id: int,
    platform: str,
    language: str,
    target_slot: int,
    sibling_docs: Iterable[Any],
) -> bool:
    """檢查同專案、同平台、同語言下是否已有另一份文件明確占用目標槽位。"""
    for other in sibling_docs:
        if getattr(other, 'id', None) == doc_id:
            continue
        if getattr(other, 'platform', None) != platform or getattr(other, 'language', None) != language:
            continue
        other_attrs = getattr(other, 'attributes', None) or {}
        if other_attrs.get('slot_index') == target_slot:
            return True
    return False


# =============================================================================
# 狀態、徽章、異常計算
# =============================================================================

def doc_fingerprint(doc: Any) -> str:
    """與 languages.py 相同的內容指紋演算法，用於偵測母稿變更。"""
    title = getattr(doc, 'title', None) or ''
    body = getattr(doc, 'body', None) or ''
    return hashlib.sha256(json.dumps([title, body], ensure_ascii=False).encode()).hexdigest()


def effective_stage(doc: Any, now_utc: Optional[datetime] = None) -> str:
    """與 StudioDocument.to_dict 一致的有效階段判斷。"""
    now = now_utc or datetime.utcnow()
    stage = getattr(doc, 'stage', 'write')
    content_id = getattr(doc, 'content_id', None)
    scheduled_at = getattr(doc, 'scheduled_at', None)
    if content_id and stage == 'scheduled' and scheduled_at and scheduled_at <= now:
        return 'published'
    return stage


def doc_target_dt(doc: Any) -> Optional[datetime]:
    """文件目標發布時間（UTC naive）：優先 attributes.target_publish_at，否則 scheduled_at。"""
    attrs = getattr(doc, 'attributes', None) or {}
    target = parse_stored_utc_dt(attrs.get('target_publish_at'))
    if target is not None:
        return target
    scheduled_at = getattr(doc, 'scheduled_at', None)
    return parse_stored_utc_dt(scheduled_at)


def _has_typed_link(
    doc: Any,
    project_links: Sequence[Dict[str, Any]],
    link_type: str,
) -> bool:
    doc_attrs = getattr(doc, 'attributes', None) or {}
    doc_links = doc_attrs.get('links') or []
    for link in doc_links:
        if isinstance(link, dict) and link.get('type') == link_type and (link.get('url') or '').strip():
            return True
    doc_lang = getattr(doc, 'language', None)
    for link in project_links:
        if not isinstance(link, dict):
            continue
        if link.get('type') != link_type or not (link.get('url') or '').strip():
            continue
        link_lang = link.get('language')
        if not link_lang or link_lang == 'all' or link_lang == doc_lang:
            return True
    return False


def is_missing_link(doc: Any, project_links: Sequence[Dict[str, Any]], stage: str) -> bool:
    if stage != 'published':
        return False
    platform = getattr(doc, 'platform', None)
    if platform == 'podcast':
        return not _has_typed_link(doc, project_links, 'podcast_host')
    if platform == 'youtube':
        return not _has_typed_link(doc, project_links, 'youtube')
    return not (getattr(doc, 'published_url', None) or '').strip()


def is_overdue(doc: Any, now_utc: Optional[datetime] = None, stage: Optional[str] = None) -> bool:
    now = now_utc or datetime.utcnow()
    eff_stage = stage if stage is not None else effective_stage(doc, now)
    if eff_stage in ('published', 'archived'):
        return False
    target = doc_target_dt(doc)
    return target is not None and target < now


def compute_doc_badges(
    doc: Any,
    project_links: Sequence[Dict[str, Any]],
    now_utc: Optional[datetime] = None,
    source_doc: Any = None,
) -> List[str]:
    """計算矩陣儲存格文件的狀態徽章清單。"""
    now = now_utc or datetime.utcnow()
    attrs = getattr(doc, 'attributes', None) or {}
    stage = effective_stage(doc, now)
    badges: List[str] = []

    if attrs.get('translation_review_pending'):
        badges.append('review_pending')
    if is_overdue(doc, now, stage=stage):
        badges.append('overdue')
    if is_missing_link(doc, project_links, stage):
        badges.append('missing_link')
    source_fp = getattr(doc, 'source_fingerprint', None)
    if source_doc is not None and source_fp and source_fp != doc_fingerprint(source_doc):
        badges.append('source_changed')

    return badges


def compute_doc_exceptions(
    doc: Any,
    project_links: Sequence[Dict[str, Any]],
    now_utc: Optional[datetime] = None,
) -> List[str]:
    """計算單一文件在週檢視中的異常類型清單（可能同時有多種）。"""
    now = now_utc or datetime.utcnow()
    stage = effective_stage(doc, now)
    if stage == 'archived':
        return []

    attrs = getattr(doc, 'attributes', None) or {}
    exceptions: List[str] = []

    target = doc_target_dt(doc)
    if is_overdue(doc, now, stage=stage):
        exceptions.append('overdue')
    elif (
        stage not in ('scheduled', 'published')
        and target is not None
        and now <= target <= now + timedelta(hours=72)
    ):
        exceptions.append('due_soon_unscheduled')

    if is_missing_link(doc, project_links, stage):
        exceptions.append('missing_link')
    if attrs.get('translation_review_pending'):
        exceptions.append('review_pending')

    return exceptions


# =============================================================================
# 矩陣組裝與進度計算（純函式）
# =============================================================================

def _extract_slot_index(doc: Any) -> Optional[int]:
    attrs = getattr(doc, 'attributes', None) or {}
    val = attrs.get('slot_index')
    if type(val) is int and 1 <= val <= MAX_SLOTS:
        return val
    return None


def _matrix_rows_and_columns(cfg: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, set]]:
    master = cfg.get('master_language', 'zh-TW')
    columns = [
        {
            'code': lang['code'],
            'label': lang['label'],
            'owner': lang.get('owner', ''),
            'active': True,
            'is_master': lang['code'] == master,
        }
        for lang in active_languages(cfg)
    ]
    lang_platform_sets: Dict[str, set] = {
        col['code']: set(platforms_for_language(cfg, col['code']))
        for col in columns
    }
    used_platforms = set()
    for pset in lang_platform_sets.values():
        used_platforms.update(pset)

    rows: List[Dict[str, Any]] = []
    for plat in cfg.get('platforms') or []:
        if plat['code'] not in used_platforms:
            continue
        slots = plat.get('slots', 1)
        for slot in range(1, slots + 1):
            rows.append({
                'platform': plat['code'],
                'label': plat['label'],
                'slot': slot,
                'slots': slots,
                'lead_days': plat.get('lead_days', 0),
            })
    return rows, columns, lang_platform_sets


def map_documents_to_matrix(
    docs: Sequence[Any],
    rows: Sequence[Dict[str, Any]],
    columns: Sequence[Dict[str, Any]],
) -> Tuple[Dict[Tuple[str, int, str], Any], List[Any]]:
    """將專案文件對應到 (platform, slot, language) 儲存格，放不進去的歸入 extra_documents。

    規則：
    1. 先放有明確 slot_index 且落在矩陣格內的文件（同格重複時保留較早建立者，其餘入 extra）。
    2. 再放無 slot_index 的文件：若該 (platform, 1, language) 格存在且尚空則補入，否則入 extra。
    """
    valid_cells = {
        (row['platform'], row['slot'], col['code'])
        for row in rows
        for col in columns
    }
    ordered = sorted(docs, key=lambda d: (getattr(d, 'id', 0) or 0))
    placed: Dict[Tuple[str, int, str], Any] = {}
    unslotted: List[Any] = []
    extras: List[Any] = []

    for doc in ordered:
        slot = _extract_slot_index(doc)
        if slot is None:
            unslotted.append(doc)
            continue
        key = (getattr(doc, 'platform', None), slot, getattr(doc, 'language', None))
        if key in valid_cells and key not in placed:
            placed[key] = doc
        else:
            extras.append(doc)

    for doc in unslotted:
        key = (getattr(doc, 'platform', None), 1, getattr(doc, 'language', None))
        if key in valid_cells and key not in placed:
            placed[key] = doc
        else:
            extras.append(doc)

    extras.sort(key=lambda d: (getattr(d, 'id', 0) or 0))
    return placed, extras


def _serialize_doc_for_matrix(
    doc: Any,
    cfg: Dict[str, Any],
    project_links: Sequence[Dict[str, Any]],
    docs_by_id: Dict[int, Any],
    now_utc: datetime,
) -> Dict[str, Any]:
    base = doc.to_dict(include_body=False)
    src_id = getattr(doc, 'translation_source_id', None)
    source_doc = docs_by_id.get(src_id) if src_id else None
    base['badges'] = compute_doc_badges(doc, project_links, now_utc=now_utc, source_doc=source_doc)
    base['effective_owner'] = effective_owner(cfg, getattr(doc, 'attributes', None), getattr(doc, 'language', ''))
    return base


def project_with_episode_meta(project_dict: Dict[str, Any]) -> Dict[str, Any]:
    attrs = project_dict.get('attributes') or {}
    return {
        **project_dict,
        'episode_code': attrs.get('episode_code'),
        'target_week': attrs.get('target_week'),
        'target_publish_at': attrs.get('target_publish_at'),
        'links': attrs.get('links') or [],
    }


def build_project_matrix(
    project_dict: Dict[str, Any],
    docs: Sequence[Any],
    cfg: Dict[str, Any],
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    """組裝 GET /projects/<id>/matrix 的完整回應結構。"""
    now = now_utc or datetime.utcnow()
    proj_meta = project_with_episode_meta(project_dict)
    project_links = proj_meta['links']
    docs_by_id = {d.id: d for d in docs if getattr(d, 'id', None) is not None}

    if not cfg.get('enabled'):
        return {
            'enabled': False,
            'project': proj_meta,
            'columns': [],
            'rows': [],
            'cells': [],
            'extra_documents': [
                _serialize_doc_for_matrix(d, cfg, project_links, docs_by_id, now)
                for d in docs
            ],
            'progress': {'planned': 0, 'created': 0, 'scheduled': 0, 'published': 0, 'done_ratio': 0.0},
        }

    rows, columns, lang_platform_sets = _matrix_rows_and_columns(cfg)
    placed, extras = map_documents_to_matrix(docs, rows, columns)

    cells: List[Dict[str, Any]] = []
    planned_n = created_n = scheduled_n = published_n = 0

    for row in rows:
        for col in columns:
            key = (row['platform'], row['slot'], col['code'])
            is_planned = row['platform'] in lang_platform_sets[col['code']]
            doc = placed.get(key)
            doc_data = (
                _serialize_doc_for_matrix(doc, cfg, project_links, docs_by_id, now)
                if doc is not None else None
            )
            cells.append({
                'platform': row['platform'],
                'slot': row['slot'],
                'language': col['code'],
                'planned': is_planned,
                'document': doc_data,
            })
            if is_planned:
                planned_n += 1
                if doc is not None:
                    created_n += 1
                    st = effective_stage(doc, now)
                    if st == 'scheduled':
                        scheduled_n += 1
                    elif st == 'published':
                        published_n += 1

    done_ratio = round(published_n / planned_n, 4) if planned_n > 0 else 0.0
    return {
        'enabled': True,
        'project': proj_meta,
        'columns': columns,
        'rows': rows,
        'cells': cells,
        'extra_documents': [
            _serialize_doc_for_matrix(d, cfg, project_links, docs_by_id, now)
            for d in extras
        ],
        'progress': {
            'planned': planned_n,
            'created': created_n,
            'scheduled': scheduled_n,
            'published': published_n,
            'done_ratio': done_ratio,
        },
    }


def compute_project_list_progress(
    docs: Sequence[Any],
    cfg: Dict[str, Any],
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    """供 GET /projects 列表使用的輕量進度摘要：{planned, published, scheduled, total_docs, overdue}。"""
    now = now_utc or datetime.utcnow()
    rows, columns, lang_platform_sets = _matrix_rows_and_columns(cfg)
    placed, _ = map_documents_to_matrix(docs, rows, columns)

    planned_n = published_n = scheduled_n = 0
    for row in rows:
        for col in columns:
            if row['platform'] not in lang_platform_sets[col['code']]:
                continue
            planned_n += 1
            doc = placed.get((row['platform'], row['slot'], col['code']))
            if doc is not None:
                st = effective_stage(doc, now)
                if st == 'published':
                    published_n += 1
                elif st == 'scheduled':
                    scheduled_n += 1

    overdue = any(is_overdue(d, now) for d in docs)
    return {
        'planned': planned_n,
        'published': published_n,
        'scheduled': scheduled_n,
        'total_docs': len(docs),
        'overdue': overdue,
    }


# =============================================================================
# 模板批次規劃（純函式，保證冪等）
# =============================================================================

def plan_template_cells(
    project_title: str,
    existing_docs: Sequence[Any],
    cfg: Dict[str, Any],
    languages: Optional[Sequence[str]] = None,
    platforms: Optional[Sequence[str]] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """計算套用模板時要建立哪些儲存格文件、略過哪些，以及原因（純函式、冪等）。

    回傳 ({'to_create': [...], 'skipped': [...]}, error_message)。
    每個 to_create 項目排序保證同 (platform, slot) 內母稿語言優先建立。
    """
    if not cfg.get('enabled'):
        return None, '尚未啟用集數矩陣'

    rows, columns, lang_platform_sets = _matrix_rows_and_columns(cfg)
    active_lang_map = {col['code']: col for col in columns}
    platform_map = {p['code']: p for p in (cfg.get('platforms') or [])}
    master_lang = cfg.get('master_language', 'zh-TW')

    if languages is not None:
        if not isinstance(languages, list):
            return None, 'languages 必須為陣列'
        target_langs: List[str] = []
        for code in languages:
            if not isinstance(code, str) or code not in active_lang_map:
                return None, f'語言「{code}」未在啟用清單中'
            if code not in target_langs:
                target_langs.append(code)
    else:
        target_langs = [col['code'] for col in columns]

    explicit_blog = False
    if platforms is not None:
        if not isinstance(platforms, list):
            return None, 'platforms 必須為陣列'
        target_platforms: List[str] = []
        for code in platforms:
            if not isinstance(code, str) or code not in platform_map:
                return None, f'平台「{code}」未在設定清單中'
            if code not in target_platforms:
                target_platforms.append(code)
        explicit_blog = 'blog' in target_platforms
    else:
        target_platforms = [p['code'] for p in (cfg.get('platforms') or [])]

    placed, _ = map_documents_to_matrix(existing_docs, rows, columns)

    # 母稿語言排在最前面，確保同 (platform, slot) 建立時先建母稿以提供 work_id / translation_source_id
    ordered_langs = sorted(
        target_langs,
        key=lambda code: (0 if code == master_lang else 1, target_langs.index(code)),
    )

    to_create: List[Dict[str, Any]] = []
    skipped: List[Dict[str, Any]] = []

    for p_code in target_platforms:
        plat = platform_map[p_code]
        slots = plat.get('slots', 1)
        for slot in range(1, slots + 1):
            for lang_code in ordered_langs:
                if p_code not in lang_platform_sets.get(lang_code, set()):
                    continue

                if p_code == 'blog':
                    if lang_code != master_lang:
                        skipped.append({
                            'platform': p_code,
                            'slot': slot,
                            'language': lang_code,
                            'reason': 'skipped_blog_translation',
                        })
                        continue
                    if not explicit_blog:
                        skipped.append({
                            'platform': p_code,
                            'slot': slot,
                            'language': lang_code,
                            'reason': 'skipped_blog_not_requested',
                        })
                        continue
                    if slot > 1:
                        skipped.append({
                            'platform': p_code,
                            'slot': slot,
                            'language': lang_code,
                            'reason': 'skipped_blog_extra_slot',
                        })
                        continue

                if (p_code, slot, lang_code) in placed:
                    skipped.append({
                        'platform': p_code,
                        'slot': slot,
                        'language': lang_code,
                        'reason': 'already_exists',
                    })
                    continue

                lang_label = active_lang_map[lang_code]['label']
                suffix = f'｜{plat["label"]} #{slot}｜{lang_label}'
                max_prefix = max(1, 200 - len(suffix))
                title = f'{project_title[:max_prefix]}{suffix}'[:200]
                to_create.append({
                    'platform': p_code,
                    'slot': slot,
                    'language': lang_code,
                    'title': title,
                    'is_master': lang_code == master_lang,
                })

    return {'to_create': to_create, 'skipped': skipped}, None
