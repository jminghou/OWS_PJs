"""Studio 集數矩陣（Episode Matrix）單元測試與 SQLite 路由測試。

覆蓋純函式（設定驗證、連結驗證、中繼資料白名單、週次計算、徽章與異常、模板冪等規劃、槽位衝突）
以及完整 Flask 路由（設定、矩陣檢視、套用模板、受控 PATCH meta、週次檢視、既有 API 向後相容）。
"""
import copy
import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from flask import Flask
from flask_jwt_extended import JWTManager, create_access_token
from sqlalchemy import BigInteger, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles

from core.backend_engine.factory import cache, db, limiter
from core.backend_engine.models import Category, Content, Setting, Tag, User, content_tags
from core.backend_engine.services.rbac import RBACService
from packages.studio import constants
from packages.studio import episode_matrix as em
from packages.studio.blueprint import studio_bp
from packages.studio.models import (
    STUDIO_SCHEMA, StudioCard, StudioCardRef, StudioDocument, StudioProject,
    StudioRevision, StudioTag, StudioTagging,
)


@compiles(JSONB, 'sqlite')
def _jsonb_on_sqlite(type_, compiler, **kw):
    return 'JSON'


@compiles(BigInteger, 'sqlite')
def _bigint_on_sqlite(type_, compiler, **kw):
    return 'INTEGER'


def _fake_doc(
    doc_id,
    platform='facebook',
    language='zh-TW',
    stage='write',
    title='Test',
    body='',
    attributes=None,
    scheduled_at=None,
    published_at=None,
    published_url=None,
    content_id=None,
    work_id='w-1',
    translation_source_id=None,
    source_fingerprint=None,
):
    doc = SimpleNamespace(
        id=doc_id,
        project_id=1,
        platform=platform,
        language=language,
        stage=stage,
        title=title,
        body=body,
        attributes=dict(attributes) if attributes else {},
        scheduled_at=scheduled_at,
        published_at=published_at,
        published_url=published_url,
        content_id=content_id,
        work_id=work_id,
        translation_source_id=translation_source_id,
        source_fingerprint=source_fingerprint,
    )

    def to_dict(include_body=True):
        data = {
            'id': doc.id,
            'project_id': doc.project_id,
            'platform': doc.platform,
            'work_id': doc.work_id,
            'language': doc.language,
            'translation_source_id': doc.translation_source_id,
            'title': doc.title,
            'stage': em.effective_stage(doc),
            'content_id': doc.content_id,
            'scheduled_at': doc.scheduled_at.isoformat() if doc.scheduled_at else None,
            'published_at': doc.published_at.isoformat() if doc.published_at else None,
            'published_url': doc.published_url,
            'attributes': doc.attributes or {},
        }
        if include_body:
            data['body'] = doc.body
        return data

    doc.to_dict = to_dict
    return doc


def _small_config(**overrides):
    cfg = {
        'enabled': True,
        'master_language': 'zh-TW',
        'episode_code_format': 'EP{year}-W{week:02d}-{seq:02d}',
        'languages': [
            {'code': 'zh-TW', 'label': '繁中', 'owner': '小美', 'active': True},
            {'code': 'en',    'label': '英文', 'owner': 'Alice', 'active': True},
            {'code': 'ja',    'label': '日文', 'owner': 'Yuki', 'active': True},
        ],
        'platforms': [
            {'code': 'blog',     'label': '部落格',   'slots': 1, 'lead_days': 0},
            {'code': 'podcast',  'label': 'Podcast',  'slots': 1, 'lead_days': 0},
            {'code': 'youtube',  'label': 'YouTube',  'slots': 1, 'lead_days': 0},
            {'code': 'facebook', 'label': 'Facebook', 'slots': 2, 'lead_days': 2},
        ],
        'language_platforms': {
            'zh-TW': ['blog', 'podcast', 'youtube', 'facebook'],
            'en':    ['blog', 'youtube', 'facebook'],
            'ja':    ['blog', 'facebook'],
        },
    }
    cfg.update(overrides)
    return cfg


class EpisodeMatrixPureTests(unittest.TestCase):
    def test_platforms_preserve_existing_order_and_append_new(self):
        self.assertEqual(
            constants.PLATFORMS,
            ('blog', 'facebook', 'instagram', 'threads', 'linkedin', 'newsletter', 'video_script', 'podcast', 'youtube'),
        )
        self.assertEqual(constants.PLATFORMS_BOUND_TO_CONTENT, ('blog',))

    def test_podcast_weekly_preset_passes_validation_and_matches_spec(self):
        preset = em.get_preset()
        self.assertEqual(preset, em.PODCAST_WEEKLY_PRESET)
        self.assertIsNone(em.validate_config(preset))
        self.assertTrue(preset['enabled'])
        self.assertEqual(preset['master_language'], 'zh-TW')
        self.assertEqual(
            [l['code'] for l in preset['languages']],
            ['zh-TW', 'zh-CN', 'en', 'ja', 'ko', 'es', 'nb', 'fr', 'de', 'ru', 'vi'],
        )
        self.assertTrue(all(l['owner'] == '' for l in preset['languages']))
        slots_by_platform = {p['code']: p['slots'] for p in preset['platforms']}
        self.assertEqual(slots_by_platform, {
            'blog': 1, 'podcast': 1, 'youtube': 1,
            'facebook': 3, 'instagram': 3, 'threads': 3, 'newsletter': 1,
        })
        self.assertIn('podcast', preset['language_platforms']['zh-TW'])
        for code in ('zh-CN', 'en', 'ja', 'ko', 'es', 'nb', 'fr', 'de', 'ru', 'vi'):
            self.assertNotIn('podcast', preset['language_platforms'][code])
            self.assertEqual(
                preset['language_platforms'][code],
                ['blog', 'youtube', 'facebook', 'instagram', 'threads', 'newsletter'],
            )

    def test_validate_config_rejects_invalid_cases(self):
        base = _small_config()
        self.assertIsNone(em.validate_config(base))
        # 停用空設定合法
        self.assertIsNone(em.validate_config({'enabled': False, 'languages': [], 'platforms': []}))

        bad_cases = [
            'not-a-dict',
            {**base, 'enabled': 'yes'},
            {**base, 'languages': []},
            {**base, 'platforms': []},
            {**base, 'master_language': 'fr'},
            {**base, 'languages': [{'code': 'ZH-TW', 'label': '繁中', 'active': True}]},
            {**base, 'languages': [{'code': 'zh-TW123456', 'label': '太長', 'active': True}], 'master_language': 'zh-TW123456'},
            {**base, 'languages': [
                {'code': 'zh-TW', 'label': '繁中', 'active': True},
                {'code': 'zh-TW', 'label': '重複', 'active': True},
            ]},
            {**base, 'languages': [{'code': 'zh-TW', 'label': '', 'active': True}]},
            {**base, 'languages': [{'code': 'zh-TW', 'label': 'a' * 31, 'active': True}]},
            {**base, 'languages': [{'code': 'zh-TW', 'label': '繁中', 'owner': 'x' * 61, 'active': True}]},
            {**base, 'languages': [
                {'code': 'zh-TW', 'label': '繁中', 'active': False},
                {'code': 'en', 'label': '英文', 'active': True},
            ]},
            {**base, 'platforms': [{'code': 'tiktok', 'label': 'TikTok', 'slots': 1}]},
            {**base, 'platforms': [
                {'code': 'podcast', 'label': 'P1', 'slots': 1},
                {'code': 'podcast', 'label': 'P2', 'slots': 1},
            ]},
            {**base, 'platforms': [{'code': 'podcast', 'label': 'Podcast', 'slots': 0}]},
            {**base, 'platforms': [{'code': 'podcast', 'label': 'Podcast', 'slots': 6}]},
            {**base, 'platforms': [{'code': 'podcast', 'label': 'Podcast', 'slots': True}]},
            {**base, 'platforms': [{'code': 'podcast', 'label': '', 'slots': 1}]},
            {**base, 'language_platforms': {'fr': ['podcast']}},
            {**base, 'language_platforms': {'zh-TW': ['linkedin']}},
            {**base, 'link_types': []},
            {**base, 'link_types': ['Bad-Type']},
            {**base, 'link_types': ['drive', 'drive']},
        ]
        for case in bad_cases:
            with self.subTest(case=case):
                err = em.validate_config(case)
                self.assertIsInstance(err, str)
                self.assertTrue(len(err) > 0)

    def test_normalize_config_fallback_for_invalid_input(self):
        self.assertEqual(em.normalize_config(None)['enabled'], False)
        self.assertEqual(em.normalize_config([])['languages'], [])
        # language_platforms 未列出的語言預設擁有全部已設定平台
        cfg = em.normalize_config(_small_config(language_platforms={'zh-TW': ['podcast']}))
        self.assertEqual(em.platforms_for_language(cfg, 'zh-TW'), ['podcast'])
        self.assertEqual(em.platforms_for_language(cfg, 'en'), ['blog', 'podcast', 'youtube', 'facebook'])

    def test_links_validation_and_updated_at(self):
        cfg = em.normalize_config(_small_config())
        raw = [
            {
                'type': 'podcast_host',
                'label': 'Apple Podcast',
                'url': 'https://podcasts.apple.com/tw/episode/1',
                'language': 'zh-TW',
                'status': 'published',
                'note': '主連結',
            },
            {
                'id': 'fixed-id-1',
                'type': 'drive',
                'label': '母帶',
                'url': 'https://drive.google.com/file/d/abc',
                'language': 'all',
                'status': 'ready',
            },
        ]
        links, err = em.validate_and_normalize_links(raw, [], cfg, now_iso='2026-04-01T00:00:00')
        self.assertIsNone(err)
        self.assertEqual(len(links), 2)
        self.assertEqual(len(links[0]['id']), 32)  # uuid4 hex
        self.assertEqual(links[0]['updated_at'], '2026-04-01T00:00:00')
        self.assertEqual(links[1]['id'], 'fixed-id-1')

        # 未修改的連結保留原 updated_at；有修改的更新 updated_at
        raw_next = copy.deepcopy(links)
        raw_next[1]['status'] = 'broken'
        links2, err2 = em.validate_and_normalize_links(raw_next, links, cfg, now_iso='2026-04-02T00:00:00')
        self.assertIsNone(err2)
        self.assertEqual(links2[0]['updated_at'], '2026-04-01T00:00:00')
        self.assertEqual(links2[1]['updated_at'], '2026-04-02T00:00:00')

        # 各種非法連結
        invalid_urls = [
            'javascript:alert(1)',
            'JAVASCRIPT:void(0)',
            'data:text/html,<script>alert(1)</script>',
            'ftp://example.com/file.mp3',
            '/relative/path',
            'https://',
            'https://example.com/' + 'a' * 500,
            'https://example.com/has space',
            '',
        ]
        for bad_url in invalid_urls:
            with self.subTest(bad_url=bad_url):
                _, l_err = em.validate_and_normalize_links(
                    [{'type': 'other', 'label': 'x', 'url': bad_url, 'language': 'all', 'status': 'draft'}],
                    [], cfg,
                )
                self.assertIsNotNone(l_err)

        # 超出數量上限、非法類型、非法語言、非法狀態、重複 id
        too_many = [
            {'type': 'other', 'label': f'L{i}', 'url': f'https://example.com/{i}', 'language': 'all', 'status': 'draft'}
            for i in range(51)
        ]
        self.assertIsNotNone(em.validate_and_normalize_links(too_many, [], cfg)[1])
        self.assertIsNotNone(em.validate_and_normalize_links(
            [{'type': 'unknown', 'label': 'x', 'url': 'https://example.com', 'language': 'all', 'status': 'draft'}],
            [], cfg,
        )[1])
        self.assertIsNotNone(em.validate_and_normalize_links(
            [{'type': 'other', 'label': 'x', 'url': 'https://example.com', 'language': 'fr', 'status': 'draft'}],
            [], cfg,
        )[1])
        self.assertIsNotNone(em.validate_and_normalize_links(
            [{'type': 'other', 'label': 'x', 'url': 'https://example.com', 'language': 'all', 'status': 'unknown'}],
            [], cfg,
        )[1])
        self.assertIsNotNone(em.validate_and_normalize_links(
            [
                {'id': 'dup', 'type': 'other', 'label': 'a', 'url': 'https://a.test', 'language': 'all', 'status': 'draft'},
                {'id': 'dup', 'type': 'other', 'label': 'b', 'url': 'https://b.test', 'language': 'all', 'status': 'draft'},
            ],
            [], cfg,
        )[1])

    def test_meta_whitelists_and_removal(self):
        cfg = em.normalize_config(_small_config())
        # 未知欄位被擋
        self.assertIsNotNone(em.validate_project_meta({'unknown_key': 1}, {}, cfg)[1])
        self.assertIsNotNone(em.validate_document_meta({'translation_review_pending': False}, {}, cfg)[1])

        # 合法寫入並保留既有屬性
        attrs, err = em.validate_project_meta(
            {
                'episode_code': 'EP2026-W15-01',
                'target_week': '2026-W15',
                'target_publish_at': '2026-04-10T10:00',  # 台灣時間 → 02:00 UTC
            },
            {'external_id': 'banana-1'},
            cfg,
        )
        self.assertIsNone(err)
        self.assertEqual(attrs['external_id'], 'banana-1')
        self.assertEqual(attrs['episode_code'], 'EP2026-W15-01')
        self.assertEqual(attrs['target_week'], '2026-W15')
        self.assertEqual(attrs['target_publish_at'], '2026-04-10T02:00:00')

        # 設為 null 移除欄位
        attrs2, err2 = em.validate_project_meta({'episode_code': None, 'target_week': None}, attrs, cfg)
        self.assertIsNone(err2)
        self.assertNotIn('episode_code', attrs2)
        self.assertNotIn('target_week', attrs2)
        self.assertEqual(attrs2['external_id'], 'banana-1')

        # 非法週次與槽位
        self.assertIsNotNone(em.validate_project_meta({'target_week': '2026-W00'}, {}, cfg)[1])
        self.assertIsNotNone(em.validate_project_meta({'target_week': '2026-W54'}, {}, cfg)[1])
        self.assertIsNotNone(em.validate_document_meta({'slot_index': 0}, {}, cfg)[1])
        self.assertIsNotNone(em.validate_document_meta({'slot_index': 6}, {}, cfg)[1])
        self.assertIsNotNone(em.validate_document_meta({'slot_index': True}, {}, cfg)[1])

        d_attrs, d_err = em.validate_document_meta({'slot_index': 2, 'format': 'reel', 'owner': 'Bob'}, {}, cfg)
        self.assertIsNone(d_err)
        self.assertEqual(d_attrs, {'slot_index': 2, 'format': 'reel', 'owner': 'Bob'})

    def test_slot_collision_detection(self):
        siblings = [
            _fake_doc(1, platform='facebook', language='zh-TW', attributes={'slot_index': 1}),
            _fake_doc(2, platform='facebook', language='zh-TW', attributes={'slot_index': 2}),
            _fake_doc(3, platform='facebook', language='en', attributes={'slot_index': 1}),
            _fake_doc(4, platform='facebook', language='zh-TW', attributes={}),  # 未指定 slot
        ]
        self.assertTrue(em.has_slot_collision(2, 'facebook', 'zh-TW', 1, siblings))
        self.assertFalse(em.has_slot_collision(1, 'facebook', 'zh-TW', 1, siblings))  # 自己不撞自己
        self.assertFalse(em.has_slot_collision(4, 'facebook', 'zh-TW', 3, siblings))
        self.assertFalse(em.has_slot_collision(3, 'facebook', 'en', 2, siblings))

    def test_week_matching_uses_taipei_timezone(self):
        # 2026-04-13 01:00+08:00 是台灣週一（2026-W16），但 UTC 是 2026-04-12 17:00（UTC 週日 W15）
        attrs = {'target_publish_at': '2026-04-12T17:00:00'}
        self.assertTrue(em.project_matches_week(attrs, '2026-W16'))
        self.assertFalse(em.project_matches_week(attrs, '2026-W15'))
        # 明確設 target_week 優先於 target_publish_at
        self.assertTrue(em.project_matches_week({**attrs, 'target_week': '2026-W17'}, '2026-W17'))
        self.assertFalse(em.project_matches_week({**attrs, 'target_week': '2026-W17'}, '2026-W16'))

    def test_badges_and_exceptions(self):
        now = datetime(2026, 4, 10, 12, 0, 0)
        master = _fake_doc(1, platform='facebook', language='zh-TW', title='New Title', body='Updated')
        doc_overdue = _fake_doc(
            2, platform='facebook', language='en', stage='write',
            translation_source_id=1,
            source_fingerprint=em.doc_fingerprint(_fake_doc(1, title='Old Title', body='Old')),
            attributes={
                'translation_review_pending': True,
                'target_publish_at': (now - timedelta(hours=2)).isoformat(),
            },
        )
        badges = em.compute_doc_badges(doc_overdue, [], now_utc=now, source_doc=master)
        self.assertEqual(set(badges), {'review_pending', 'overdue', 'source_changed'})
        self.assertEqual(set(em.compute_doc_exceptions(doc_overdue, [], now_utc=now)), {'overdue', 'review_pending'})

        # due_soon_unscheduled: 48 小時內且未排程
        doc_soon = _fake_doc(3, stage='edit', attributes={'target_publish_at': (now + timedelta(hours=48)).isoformat()})
        self.assertEqual(em.compute_doc_exceptions(doc_soon, [], now_utc=now), ['due_soon_unscheduled'])
        # 已排程則不屬 due_soon_unscheduled
        doc_sched = _fake_doc(4, stage='scheduled', scheduled_at=now + timedelta(hours=12))
        self.assertEqual(em.compute_doc_exceptions(doc_sched, [], now_utc=now), [])

        # missing_link: podcast 需要 podcast_host，youtube 需要 youtube，social 需要 published_url
        pod_pub = _fake_doc(5, platform='podcast', language='zh-TW', stage='published')
        self.assertIn('missing_link', em.compute_doc_badges(pod_pub, [], now_utc=now))
        proj_links = [{'type': 'podcast_host', 'url': 'https://host.example/ep1', 'language': 'zh-TW'}]
        self.assertNotIn('missing_link', em.compute_doc_badges(pod_pub, proj_links, now_utc=now))

        yt_pub = _fake_doc(6, platform='youtube', language='en', stage='published')
        self.assertIn('missing_link', em.compute_doc_badges(yt_pub, proj_links, now_utc=now))
        yt_links = [{'type': 'youtube', 'url': 'https://youtube.com/watch?v=123', 'language': 'en'}]
        self.assertNotIn('missing_link', em.compute_doc_badges(yt_pub, yt_links, now_utc=now))

        fb_pub = _fake_doc(7, platform='facebook', language='zh-TW', stage='published')
        self.assertIn('missing_link', em.compute_doc_badges(fb_pub, [], now_utc=now))
        fb_pub.published_url = 'https://facebook.com/post/1'
        self.assertNotIn('missing_link', em.compute_doc_badges(fb_pub, [], now_utc=now))

    def test_template_planning_is_idempotent_and_skips_non_master_blog(self):
        cfg = em.normalize_config(_small_config())
        plan1, err1 = em.plan_template_cells('EP01 親子溝通', [], cfg)
        self.assertIsNone(err1)
        # 未指定 platforms 時不建任何 blog
        self.assertFalse(any(item['platform'] == 'blog' for item in plan1['to_create']))
        # podcast 只排 zh-TW；youtube 排 zh-TW, en；facebook (2 slots) 排 zh-TW, en, ja → 1 + 2 + 6 = 9
        self.assertEqual(len(plan1['to_create']), 9)
        self.assertEqual(plan1['to_create'][0]['title'], 'EP01 親子溝通｜Podcast #1｜繁中')
        # 同 (platform, slot) 母稿語言排最前
        yt_items = [i for i in plan1['to_create'] if i['platform'] == 'youtube']
        self.assertEqual([i['language'] for i in yt_items], ['zh-TW', 'en'])

        # 模擬建立完成後再規劃一次 → 空清單（完全冪等）
        created_docs = [
            _fake_doc(idx + 1, platform=i['platform'], language=i['language'], attributes={'slot_index': i['slot']})
            for idx, i in enumerate(plan1['to_create'])
        ]
        plan2, err2 = em.plan_template_cells('EP01 親子溝通', created_docs, cfg)
        self.assertIsNone(err2)
        self.assertEqual(plan2['to_create'], [])

        # 明確指定 platforms=['blog']：只建母稿 zh-TW，非母稿一律 reported as skipped_blog_translation
        blog_plan, b_err = em.plan_template_cells('EP01 親子溝通', [], cfg, platforms=['blog'])
        self.assertIsNone(b_err)
        self.assertEqual([(i['platform'], i['language'], i['slot']) for i in blog_plan['to_create']], [('blog', 'zh-TW', 1)])
        skipped_reasons = {(s['language'], s['reason']) for s in blog_plan['skipped']}
        self.assertEqual(skipped_reasons, {('en', 'skipped_blog_translation'), ('ja', 'skipped_blog_translation')})

    def test_matrix_mapping_unslotted_and_extra_documents(self):
        cfg = em.normalize_config(_small_config())
        docs = [
            _fake_doc(1, platform='facebook', language='zh-TW', attributes={}),               # 補進 slot 1
            _fake_doc(2, platform='facebook', language='zh-TW', attributes={}),               # slot 1 已滿 → extra
            _fake_doc(3, platform='linkedin', language='zh-TW', attributes={'slot_index': 1}),  # 平台不在矩陣 → extra
        ]
        matrix = em.build_project_matrix({'id': 1, 'title': 'EP1', 'attributes': {}}, docs, cfg)
        self.assertTrue(matrix['enabled'])
        fb_s1 = next(c for c in matrix['cells'] if (c['platform'], c['slot'], c['language']) == ('facebook', 1, 'zh-TW'))
        self.assertEqual(fb_s1['document']['id'], 1)
        self.assertEqual([d['id'] for d in matrix['extra_documents']], [2, 3])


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


class EpisodeMatrixRouteTests(unittest.TestCase):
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
            StudioTag.__table__,
            StudioTagging.__table__,
        ]
        for t in self.tables:
            t.create(db.engine, checkfirst=True)

        self.admin = User(username='editor', email='editor@example.test', role='admin', is_active=True)
        self.admin.set_password('Secret123')
        db.session.add(self.admin)
        db.session.commit()

        perms = {'studio.read', 'studio.write', 'contents.create', 'contents.update', 'contents.publish'}
        p = patch.object(
            RBACService, 'get_user_permissions',
            side_effect=lambda uid: perms if int(uid) == self.admin.id else set(),
        )
        p.start()
        self.addCleanup(p.stop)
        self.client = self.app.test_client()

    def tearDown(self):
        db.session.remove()
        for t in reversed(self.tables):
            t.drop(db.engine, checkfirst=True)
        self.ctx.pop()

    def headers(self):
        return {'Authorization': f'Bearer {create_access_token(identity=str(self.admin.id))}'}

    def api(self, method, path, body=None):
        return getattr(self.client, method)(
            f'/api/v1/studio{path}', json=body, headers=self.headers(),
        )

    def _create_project(self, title='EP01 測試集數'):
        r = self.api('post', '/projects', {'title': title, 'stage': 'write'})
        self.assertEqual(r.status_code, 201, r.get_json())
        return r.get_json()['project']

    def test_disabled_by_default_and_backward_compatible(self):
        r = self.api('get', '/episode-matrix/config')
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertFalse(body['config']['enabled'])
        self.assertTrue(body['preset']['enabled'])
        self.assertIn('podcast', body['platforms'])
        self.assertIn('youtube', body['platforms'])

        # 停用時週檢視回傳停用空物件
        w = self.api('get', '/episodes/week')
        self.assertEqual(w.status_code, 200)
        self.assertEqual(w.get_json(), {'enabled': False, 'episodes': [], 'exceptions': []})

        # 停用時 GET /projects 不附加 progress
        proj = self._create_project()
        listing = self.api('get', '/projects').get_json()['projects']
        self.assertNotIn('progress', listing[0])

        # 停用時非站台語言仍被拒絕
        bad_lang = self.api('post', f"/projects/{proj['id']}/documents", {
            'platform': 'facebook', 'language': 'nb', 'title': 'Norwegian post',
        })
        self.assertEqual(bad_lang.status_code, 422)

    def test_config_save_language_validation_and_apply_template_idempotent(self):
        # 驗證失敗 → 422
        bad = self.api('put', '/episode-matrix/config', {'enabled': True, 'languages': [], 'platforms': []})
        self.assertEqual(bad.status_code, 422)

        # 儲存自訂設定啟用
        cfg = _small_config()
        saved = self.api('put', '/episode-matrix/config', cfg)
        self.assertEqual(saved.status_code, 200, saved.get_json())
        self.assertTrue(saved.get_json()['config']['enabled'])

        proj = self._create_project('EP02 專注力')

        # 啟用後非 blog 允許矩陣語言（ja 不在預設站台 i18n zh-TW 內）
        r_non_blog = self.api('post', f"/projects/{proj['id']}/documents", {
            'platform': 'youtube', 'language': 'ja', 'title': 'JA YT',
        })
        self.assertEqual(r_non_blog.status_code, 201, r_non_blog.get_json())
        # 非 blog 建立翻譯版本也允許矩陣語言（en）
        r_tr = self.api('post', f"/documents/{r_non_blog.get_json()['id']}/translations", {
            'language': 'en', 'mode': 'blank',
        })
        self.assertEqual(r_tr.status_code, 201, r_tr.get_json())
        # 但 blog 仍受限於站台 i18n 語言
        r_blog_ja = self.api('post', f"/projects/{proj['id']}/documents", {
            'platform': 'blog', 'language': 'ja', 'title': 'JA Blog',
        })
        self.assertEqual(r_blog_ja.status_code, 422)
        self.assertEqual(Content.query.count(), 0)

        # dry_run 不寫入任何文件
        proj2 = self._create_project('EP03 模板測試')
        dry = self.api('post', f"/projects/{proj2['id']}/matrix/apply-template", {'dry_run': True})
        self.assertEqual(dry.status_code, 200, dry.get_json())
        self.assertTrue(dry.get_json()['dry_run'])
        self.assertEqual(dry.get_json()['created'], [])
        self.assertEqual(len(dry.get_json()['would_create']), 9)
        self.assertEqual(StudioDocument.query.filter_by(project_id=proj2['id']).count(), 0)

        # 第一次套用建立 9 筆非 blog 文件，0 筆 Content
        run1 = self.api('post', f"/projects/{proj2['id']}/matrix/apply-template", {})
        self.assertEqual(run1.status_code, 200, run1.get_json())
        self.assertEqual(len(run1.get_json()['created']), 9)
        self.assertEqual(Content.query.count(), 0)

        # 驗證同 (platform, slot) 共用 work_id，且非母稿指向母稿並標記 translation_review_pending
        fb_docs = StudioDocument.query.filter_by(project_id=proj2['id'], platform='facebook').all()
        s1_docs = [d for d in fb_docs if (d.attributes or {}).get('slot_index') == 1]
        self.assertEqual(len({d.work_id for d in s1_docs}), 1)
        master_s1 = next(d for d in s1_docs if d.language == 'zh-TW')
        en_s1 = next(d for d in s1_docs if d.language == 'en')
        self.assertEqual(en_s1.translation_source_id, master_s1.id)
        self.assertTrue((en_s1.attributes or {}).get('translation_review_pending'))

        # 第二次套用完全冪等：建立 0 筆
        run2 = self.api('post', f"/projects/{proj2['id']}/matrix/apply-template", {})
        self.assertEqual(run2.status_code, 200)
        self.assertEqual(run2.get_json()['created'], [])

        # 明確要求 platforms=['blog']：只建立 1 筆母稿 Content，非母稿回報 skipped_blog_translation
        blog_run = self.api('post', f"/projects/{proj2['id']}/matrix/apply-template", {'platforms': ['blog']})
        self.assertEqual(blog_run.status_code, 200, blog_run.get_json())
        self.assertEqual(len(blog_run.get_json()['created']), 1)
        self.assertEqual(Content.query.count(), 1)
        self.assertEqual(
            {(s['language'], s['reason']) for s in blog_run.get_json()['skipped']},
            {('en', 'skipped_blog_translation'), ('ja', 'skipped_blog_translation')},
        )

        # 移除語言不會刪除文件，既有文件改出現在 extra_documents
        shrunk = _small_config(
            languages=[{'code': 'zh-TW', 'label': '繁中', 'owner': '小美', 'active': True}],
            language_platforms={'zh-TW': ['blog', 'podcast', 'youtube', 'facebook']},
        )
        self.assertEqual(self.api('put', '/episode-matrix/config', shrunk).status_code, 200)
        mat = self.api('get', f"/projects/{proj2['id']}/matrix").get_json()
        self.assertGreater(len(mat['extra_documents']), 0)
        self.assertEqual(StudioDocument.query.filter_by(project_id=proj2['id']).count(), 10)

    def test_meta_patch_slot_collision_and_week_view(self):
        self.assertEqual(self.api('put', '/episode-matrix/config', _small_config()).status_code, 200)
        proj = self._create_project('EP04 週檢視')

        # PATCH project meta：未知鍵 422、javascript URL 422、合法鍵 200
        self.assertEqual(self.api('patch', f"/projects/{proj['id']}/meta", {'meta': {'hack': 1}}).status_code, 422)
        self.assertEqual(self.api('patch', f"/projects/{proj['id']}/meta", {
            'meta': {'links': [{'type': 'podcast_host', 'label': 'bad', 'url': 'javascript:alert(1)', 'language': 'zh-TW', 'status': 'draft'}]},
        }).status_code, 422)

        r_meta = self.api('patch', f"/projects/{proj['id']}/meta", {
            'meta': {
                'episode_code': 'EP2026-W15-01',
                'target_week': '2026-W15',
                'target_publish_at': '2026-04-10T10:00',
                'links': [{'type': 'drive', 'label': '音檔', 'url': 'https://drive.google.com/file/1', 'language': 'all', 'status': 'ready'}],
            },
        })
        self.assertEqual(r_meta.status_code, 200, r_meta.get_json())
        self.assertEqual(r_meta.get_json()['project']['attributes']['episode_code'], 'EP2026-W15-01')

        # 建立兩筆同 (facebook, zh-TW) 文件，測試槽位衝突 409 與既有 PUT 拒絕 attributes
        d1 = self.api('post', f"/projects/{proj['id']}/documents", {'platform': 'facebook', 'language': 'zh-TW'}).get_json()['document']
        d2 = self.api('post', f"/projects/{proj['id']}/documents", {'platform': 'facebook', 'language': 'zh-TW'}).get_json()['document']
        self.assertEqual(self.api('put', f"/documents/{d1['id']}", {'attributes': {'slot_index': 1}}).status_code, 422)
        self.assertEqual(self.api('patch', f"/documents/{d1['id']}/meta", {'meta': {'slot_index': 1, 'owner': '特派員'}}).status_code, 200)
        self.assertEqual(self.api('patch', f"/documents/{d2['id']}/meta", {'meta': {'slot_index': 1}}).status_code, 409)
        self.assertEqual(self.api('patch', f"/documents/{d2['id']}/meta", {'meta': {'slot_index': 2}}).status_code, 200)

        # 設逾期時間以觸發 overdue 與 GET /projects progress.overdue
        past_tw = (datetime.utcnow() + timedelta(hours=8) - timedelta(days=2)).strftime('%Y-%m-%dT%H:%M')
        self.assertEqual(self.api('patch', f"/documents/{d1['id']}/meta", {'meta': {'target_publish_at': past_tw}}).status_code, 200)

        # GET /projects 啟用時包含 progress
        projects = self.api('get', '/projects').get_json()['projects']
        p_row = next(p for p in projects if p['id'] == proj['id'])
        self.assertIn('progress', p_row)
        self.assertTrue(p_row['progress']['overdue'])
        self.assertEqual(p_row['progress']['total_docs'], 2)

        # GET /episodes/week 與 owner 篩選
        week = self.api('get', '/episodes/week?week=2026-W15&owner=特派員').get_json()
        self.assertTrue(week['enabled'])
        self.assertEqual(week['week'], '2026-W15')
        self.assertEqual(len(week['episodes']), 1)
        self.assertEqual(len(week['exceptions']), 1)
        self.assertEqual(week['exceptions'][0]['kind'], 'overdue')
        self.assertEqual(week['exceptions'][0]['owner'], '特派員')

        # 不同 owner 篩選結果為空
        week_other = self.api('get', '/episodes/week?week=2026-W15&owner=Alice').get_json()
        self.assertEqual(week_other['exceptions'], [])


if __name__ == '__main__':
    unittest.main()
