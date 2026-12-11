"""Studio 工作佇列（GET /api/v1/studio/work-queue）單元與 SQLite 路由測試。

覆蓋：
- 多值篩選（language 重複參數與逗號分隔、platform、stage、組合篩選）
- 關鍵字搜尋 q（文件標題與專案標題、不分大小寫、LIKE 萬用字元 % / _ / \\ 跳脫）
- 台北時區日期範圍邊界（如 2026-12-14T16:30:00 naive UTC = 12-15 00:30 台北）與無到期日排除規則
- 到期時間遞補順序（doc.attributes.target_publish_at > doc.scheduled_at > project.attributes.target_publish_at）
- 封存排除切換（include_archived=0/1，含封存專案與封存文件）
- 待校對篩選（review_pending=1）
- 排序（due_at 升冪、NULL 排最後，其次 updated_at 降冪）
- 分頁中繼資料與上限（per_page max 100）
- 非法 platform / stage / 日期回 422
- 唯讀驗證（studio.read 可讀、不回傳 body、不寫入資料、非 GET 回 405）
"""
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from flask import Flask
from flask_jwt_extended import JWTManager, create_access_token
from sqlalchemy import BigInteger, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles

from core.backend_engine.factory import cache, db, limiter
from core.backend_engine.models import Category, Content, Setting, Tag, User, content_tags
from core.backend_engine.services.rbac import RBACService
from packages.studio.blueprint import studio_bp
from packages.studio.models import (
    STUDIO_SCHEMA, StudioCard, StudioCardRef, StudioDocument, StudioInboxItem,
    StudioProject, StudioRevision, StudioSource, StudioTag, StudioTagging,
)


@compiles(JSONB, 'sqlite')
def _jsonb_on_sqlite(type_, compiler, **kw):
    return 'JSON'


@compiles(BigInteger, 'sqlite')
def _bigint_on_sqlite(type_, compiler, **kw):
    return 'INTEGER'


def _make_studio_app():
    app = Flask(__name__)
    app.config.update(
        SQLALCHEMY_DATABASE_URI='sqlite://',
        RATELIMIT_ENABLED=False,
        TESTING=True,
        SECRET_KEY='test-only',
        JWT_SECRET_KEY='test-only-jwt-secret-key-32bytes!',
        JWT_TOKEN_LOCATION=['headers'],
    )
    JWTManager(app)
    db.init_app(app)
    limiter.init_app(app)
    cache.init_app(app, config={'CACHE_TYPE': 'NullCache'})
    import packages.studio.api  # noqa: F401
    app.register_blueprint(studio_bp, url_prefix='/api/v1/studio')
    return app


class WorkQueueRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = _make_studio_app()

    def setUp(self):
        self.ctx = self.app.app_context()
        self.ctx.push()
        with db.engine.begin() as conn:
            attached = conn.execute(text('PRAGMA database_list')).scalars(1).all()
            schemas = {s for s in (STUDIO_SCHEMA, 'blog', 'media_lib') if s}
            for schema in schemas:
                if schema not in attached:
                    conn.execute(text(f"ATTACH DATABASE ':memory:' AS {schema}"))
        self.tables = [
            User.__table__,
            Setting.__table__,
            Category.__table__,
            Tag.__table__,
            Content.__table__,
            content_tags,
            StudioProject.__table__,
            StudioDocument.__table__,
            StudioRevision.__table__,
            StudioCard.__table__,
            StudioCardRef.__table__,
            StudioInboxItem.__table__,
            StudioSource.__table__,
            StudioTag.__table__,
            StudioTagging.__table__,
        ]
        for t in self.tables:
            t.create(db.engine, checkfirst=True)

        self.reader = User(username='reader', email='reader@example.test', role='editor', is_active=True)
        self.reader.set_password('Secret123')
        db.session.add(self.reader)
        db.session.commit()

        # 僅授與 studio.read 權限以驗證工作佇列為唯讀端點
        perms = {'studio.read'}
        p = patch.object(
            RBACService, 'get_user_permissions',
            side_effect=lambda uid: perms if int(uid) == self.reader.id else set(),
        )
        p.start()
        self.addCleanup(p.stop)
        self.client = self.app.test_client()
        self._slug_seq = 0

    def tearDown(self):
        db.session.remove()
        for t in reversed(self.tables):
            t.drop(db.engine, checkfirst=True)
        self.ctx.pop()

    def headers(self):
        return {'Authorization': f'Bearer {create_access_token(identity=str(self.reader.id))}'}

    def get_queue(self, query_string=''):
        path = '/api/v1/studio/work-queue'
        if query_string:
            path = f'{path}?{query_string}'
        return self.client.get(path, headers=self.headers())

    def _add_project(self, title='專案', stage='write', attributes=None):
        self._slug_seq += 1
        proj = StudioProject(
            title=title,
            slug=f'proj-{self._slug_seq}',
            stage=stage,
            attributes=dict(attributes) if attributes else {},
        )
        db.session.add(proj)
        db.session.flush()
        return proj

    def _add_doc(
        self,
        project,
        *,
        title='文件',
        platform='facebook',
        language='zh-TW',
        stage='write',
        body='<p>secret body</p>',
        scheduled_at=None,
        published_at=None,
        attributes=None,
        updated_at=None,
        content_id=None,
    ):
        now = updated_at or datetime(2026, 12, 10, 10, 0, 0)
        doc = StudioDocument(
            project_id=project.id,
            title=title,
            platform=platform,
            language=language,
            stage=stage,
            body=body,
            scheduled_at=scheduled_at,
            published_at=published_at,
            attributes=dict(attributes) if attributes else {},
            created_at=now,
            updated_at=now,
            content_id=content_id,
        )
        db.session.add(doc)
        db.session.flush()
        return doc

    def test_multi_value_filters_and_read_only_shape(self):
        p1 = self._add_project(title='第一集')
        d1 = self._add_doc(p1, title='繁中 FB', platform='facebook', language='zh-TW', stage='write')
        d2 = self._add_doc(p1, title='英文 IG', platform='instagram', language='en', stage='edit')
        d3 = self._add_doc(p1, title='日文 YT', platform='youtube', language='ja', stage='scheduled')
        self._add_doc(p1, title='已發布', platform='facebook', language='zh-TW', stage='published')
        db.session.commit()

        # 逗號分隔
        r1 = self.get_queue('language=zh-TW,en&platform=facebook,instagram&stage=write,edit')
        self.assertEqual(r1.status_code, 200, r1.get_json())
        body1 = r1.get_json()
        self.assertEqual({item['id'] for item in body1['items']}, {d1.id, d2.id})

        # 重複 language 參數
        r2 = self.get_queue('language=en&language=ja')
        self.assertEqual(r2.status_code, 200)
        self.assertEqual({item['id'] for item in r2.get_json()['items']}, {d2.id, d3.id})

        # 回傳結構檢查：無 body、含 project {id, title, stage}、due_at、review_pending
        sample = body1['items'][0]
        self.assertNotIn('body', sample)
        self.assertEqual(sample['project'], {'id': p1.id, 'title': '第一集', 'stage': 'write'})
        self.assertIn('due_at', sample)
        self.assertIn('review_pending', sample)
        self.assertFalse(sample['review_pending'])

        # 唯讀端點：POST / PUT / DELETE 回 405，資料列數未變
        self.assertEqual(self.client.post('/api/v1/studio/work-queue', headers=self.headers()).status_code, 405)
        self.assertEqual(self.client.put('/api/v1/studio/work-queue', headers=self.headers()).status_code, 405)
        self.assertEqual(self.client.delete('/api/v1/studio/work-queue', headers=self.headers()).status_code, 405)
        self.assertEqual(StudioDocument.query.count(), 4)

    def test_search_q_case_insensitive_and_like_wildcard_escape(self):
        p_alpha = self._add_project(title='Alpha Project')
        p_pct = self._add_project(title='Growth 100% Plan')
        p_other = self._add_project(title='Growth 1000 Plan')

        d_title = self._add_doc(p_alpha, title='Podcast Script draft')
        d_pct = self._add_doc(p_pct, title='Q4 note')
        d_other = self._add_doc(p_other, title='Q4 note')
        d_under = self._add_doc(p_alpha, title='foo_bar_v1')
        d_no_under = self._add_doc(p_alpha, title='fooXbarXv1')
        db.session.commit()

        # 文件標題不分大小寫
        r_doc = self.get_queue('q=SCRIPT')
        self.assertEqual([i['id'] for i in r_doc.get_json()['items']], [d_title.id])

        # 專案標題搜尋
        r_proj = self.get_queue('q=alpha')
        self.assertEqual({i['id'] for i in r_proj.get_json()['items']}, {d_title.id, d_under.id, d_no_under.id})

        # % 萬用字元應被跳脫，只命中真正的 100%（不命中 1000）
        r_pct = self.get_queue('q=100%25')
        self.assertEqual([i['id'] for i in r_pct.get_json()['items']], [d_pct.id])
        self.assertNotIn(d_other.id, [i['id'] for i in r_pct.get_json()['items']])

        # _ 萬用字元應被跳脫，只命中 foo_bar（不命中 fooXbar）
        r_under = self.get_queue('q=foo_bar')
        self.assertEqual([i['id'] for i in r_under.get_json()['items']], [d_under.id])

    def test_due_date_fallback_chain_and_taipei_date_boundary(self):
        # 專案層級目標時間：2026-12-16 02:00 UTC = 2026-12-16 10:00 台北
        p_with_due = self._add_project(
            title='有目標日專案',
            attributes={'target_publish_at': '2026-12-16T02:00:00'},
        )
        p_no_due = self._add_project(title='無目標日專案')

        # 1. doc.attributes.target_publish_at 優先於 scheduled_at 與 project target_publish_at
        #    2026-12-14T16:30:00 naive UTC = 2026-12-15 00:30 台北（落在 12-15！）
        d_doc_attr = self._add_doc(
            p_with_due,
            title='文件目標日',
            attributes={'target_publish_at': '2026-12-14T16:30:00'},
            scheduled_at=datetime(2026, 12, 20, 0, 0, 0),
        )
        # 2. 無 doc target_publish_at → 退回 doc.scheduled_at
        #    2026-12-14T15:30:00 naive UTC = 2026-12-14 23:30 台北（落在 12-14！）
        d_sched = self._add_doc(
            p_with_due,
            title='排程時間',
            scheduled_at=datetime(2026, 12, 14, 15, 30, 0),
        )
        # 3. 兩者皆無 → 退回 project.attributes.target_publish_at (12-16)
        d_proj_attr = self._add_doc(p_with_due, title='繼承專案目標日')
        # 4. 全無到期日
        d_none = self._add_doc(p_no_due, title='無到期日')
        db.session.commit()

        # 不帶日期篩選：全部回傳，驗證 due_at 遞補值與順序（d_sched 12-14 < d_doc_attr 12-15 < d_proj_attr 12-16 < d_none None）
        r_all = self.get_queue()
        self.assertEqual(r_all.status_code, 200)
        items_all = r_all.get_json()['items']
        self.assertEqual([i['id'] for i in items_all], [d_sched.id, d_doc_attr.id, d_proj_attr.id, d_none.id])
        by_id = {i['id']: i for i in items_all}
        self.assertEqual(by_id[d_doc_attr.id]['due_at'], '2026-12-14T16:30:00')
        self.assertEqual(by_id[d_sched.id]['due_at'], '2026-12-14T15:30:00')
        self.assertEqual(by_id[d_proj_attr.id]['due_at'], '2026-12-16T02:00:00')
        self.assertIsNone(by_id[d_none.id]['due_at'])

        # 台北邊界測試：from=2026-12-15&to=2026-12-15 只命中 2026-12-14T16:30:00（12-15 00:30 台北）
        # 且無到期日的 d_none 在有日期篩選時被排除
        r_15 = self.get_queue('from=2026-12-15&to=2026-12-15')
        self.assertEqual([i['id'] for i in r_15.get_json()['items']], [d_doc_attr.id])

        # from=2026-12-14&to=2026-12-14 只命中 2026-12-14T15:30:00（12-14 23:30 台北）
        r_14 = self.get_queue('from=2026-12-14&to=2026-12-14')
        self.assertEqual([i['id'] for i in r_14.get_json()['items']], [d_sched.id])

        # 單邊 from=2026-12-15：命中 12-15 與 12-16，排除 12-14 與無到期日
        r_from = self.get_queue('from=2026-12-15')
        self.assertEqual([i['id'] for i in r_from.get_json()['items']], [d_doc_attr.id, d_proj_attr.id])

    def test_archived_exclusion_toggles(self):
        p_active = self._add_project(title='進行中專案', stage='write')
        p_arch = self._add_project(title='封存專案', stage='archived')

        d_active = self._add_doc(p_active, title='正常文件', stage='write')
        d_arch_doc = self._add_doc(p_active, title='封存文件', stage='archived')
        d_in_arch_proj = self._add_doc(p_arch, title='封存專案內文件', stage='write')
        db.session.commit()

        # 預設 include_archived=0：排除封存文件與封存專案內文件
        r_default = self.get_queue()
        self.assertEqual([i['id'] for i in r_default.get_json()['items']], [d_active.id])

        # include_archived=1：兩者皆納入
        r_inc = self.get_queue('include_archived=1')
        self.assertEqual(
            {i['id'] for i in r_inc.get_json()['items']},
            {d_active.id, d_arch_doc.id, d_in_arch_proj.id},
        )

        # 未開 include_archived 但明確勾選 stage=archived：僅顯示非封存專案內的封存文件
        r_stage_arch = self.get_queue('stage=archived')
        self.assertEqual([i['id'] for i in r_stage_arch.get_json()['items']], [d_arch_doc.id])

    def test_review_pending_filter(self):
        p = self._add_project(title='翻譯專案')
        d_pending = self._add_doc(p, title='待校對翻譯', attributes={'translation_review_pending': True})
        self._add_doc(p, title='已校對翻譯', attributes={'translation_review_pending': False})
        self._add_doc(p, title='一般文件')
        db.session.commit()

        r = self.get_queue('review_pending=1')
        self.assertEqual(r.status_code, 200)
        items = r.get_json()['items']
        self.assertEqual([i['id'] for i in items], [d_pending.id])
        self.assertTrue(items[0]['review_pending'])

    def test_ordering_due_asc_nulls_last_then_updated_desc(self):
        p = self._add_project(title='排序測試')
        d_due_late = self._add_doc(
            p, title='晚到期',
            scheduled_at=datetime(2026, 12, 20, 0, 0, 0),
            updated_at=datetime(2026, 12, 12, 12, 0, 0),
        )
        d_due_same_old = self._add_doc(
            p, title='早到期舊更新',
            scheduled_at=datetime(2026, 12, 15, 0, 0, 0),
            updated_at=datetime(2026, 12, 10, 8, 0, 0),
        )
        d_due_same_new = self._add_doc(
            p, title='早到期新更新',
            scheduled_at=datetime(2026, 12, 15, 0, 0, 0),
            updated_at=datetime(2026, 12, 11, 8, 0, 0),
        )
        d_null_old = self._add_doc(
            p, title='無到期舊更新',
            updated_at=datetime(2026, 12, 9, 0, 0, 0),
        )
        d_null_new = self._add_doc(
            p, title='無到期新更新',
            updated_at=datetime(2026, 12, 12, 0, 0, 0),
        )
        db.session.commit()

        r = self.get_queue()
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            [i['id'] for i in r.get_json()['items']],
            [d_due_same_new.id, d_due_same_old.id, d_due_late.id, d_null_new.id, d_null_old.id],
        )

    def test_pagination_metadata_and_max_per_page(self):
        p = self._add_project(title='分頁測試')
        base = datetime(2026, 12, 1, 0, 0, 0)
        for i in range(5):
            self._add_doc(p, title=f'Doc {i}', scheduled_at=base + timedelta(days=i))
        db.session.commit()

        r1 = self.get_queue('page=1&per_page=2')
        self.assertEqual(r1.status_code, 200)
        d1 = r1.get_json()
        self.assertEqual(len(d1['items']), 2)
        self.assertEqual(d1['pagination'], {
            'page': 1, 'pages': 3, 'per_page': 2, 'total': 5, 'has_next': True, 'has_prev': False,
        })

        r2 = self.get_queue('page=2&per_page=2')
        d2 = r2.get_json()
        self.assertEqual(len(d2['items']), 2)
        self.assertEqual(d2['pagination'], {
            'page': 2, 'pages': 3, 'per_page': 2, 'total': 5, 'has_next': True, 'has_prev': True,
        })

        r3 = self.get_queue('page=3&per_page=2')
        d3 = r3.get_json()
        self.assertEqual(len(d3['items']), 1)
        self.assertEqual(d3['pagination'], {
            'page': 3, 'pages': 3, 'per_page': 2, 'total': 5, 'has_next': False, 'has_prev': True,
        })

        # per_page 上限 100
        r_cap = self.get_queue('per_page=500')
        self.assertEqual(r_cap.status_code, 200)
        self.assertEqual(r_cap.get_json()['pagination']['per_page'], 100)

    def test_invalid_params_return_422(self):
        self.assertEqual(self.get_queue('platform=tiktok').status_code, 422)
        self.assertEqual(self.get_queue('platform=blog,invalid').status_code, 422)
        self.assertEqual(self.get_queue('stage=nonexistent').status_code, 422)
        self.assertEqual(self.get_queue('from=2026/12/01').status_code, 422)
        self.assertEqual(self.get_queue('to=2026-02-30').status_code, 422)


if __name__ == '__main__':
    unittest.main()
