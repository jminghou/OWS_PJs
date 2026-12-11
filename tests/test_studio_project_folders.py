"""Studio 專案資料夾樹（Project Folders）單元測試與 SQLite 路由測試。

覆蓋：
- 純函式樹驗證與操作（巢狀建立、深度上限 8、循環檢查、重新命名、刪除上移、樂觀鎖）
- 完整 Flask 路由：GET/POST/PATCH/DELETE /project-folders、POST /project-folders/move-projects
- PATCH /projects/<id>/meta 接受 folder_id / folder_order（含集數矩陣停用時）與拒絕不存在的資料夾
- GET /projects?compact=1 輕量列表模式與既有分頁模式向後相容
"""
import unittest
from unittest.mock import patch

from flask import Flask
from flask_jwt_extended import JWTManager, create_access_token
from sqlalchemy import BigInteger, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles

from core.backend_engine.factory import cache, db, limiter
from core.backend_engine.models import Category, Content, Setting, Tag, User, content_tags
from core.backend_engine.services.rbac import RBACService
from packages.studio import episode_matrix as em
from packages.studio import project_folders as pf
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


class ProjectFoldersPureTests(unittest.TestCase):
    def test_create_nested_and_max_depth_guard(self):
        tree = pf.default_tree()
        parent_id = None
        created_ids = []
        for depth in range(1, pf.MAX_DEPTH + 1):
            folder, tree, err = pf.create_folder_in_tree(tree, f'L{depth}', parent_id=parent_id)
            self.assertIsNone(err)
            self.assertIsNotNone(folder)
            self.assertGreaterEqual(len(folder['id']), 12)
            self.assertEqual(folder['parent_id'], parent_id)
            self.assertEqual(tree['version'], depth)
            parent_id = folder['id']
            created_ids.append(folder['id'])

        # 超過 8 層被擋
        folder9, tree9, err9 = pf.create_folder_in_tree(tree, 'L9', parent_id=parent_id)
        self.assertIsNone(folder9)
        self.assertIsNone(tree9)
        self.assertIsNotNone(err9)

    def test_cycle_and_subtree_depth_rejection(self):
        tree = pf.default_tree()
        f1, tree, _ = pf.create_folder_in_tree(tree, 'Root')
        f2, tree, _ = pf.create_folder_in_tree(tree, 'Child', parent_id=f1['id'])
        f3, tree, _ = pf.create_folder_in_tree(tree, 'GrandChild', parent_id=f2['id'])

        # 移到自己底下
        _, _, err_self, st_self = pf.update_folder_in_tree(tree, f1['id'], parent_id=f1['id'])
        self.assertEqual(st_self, 422)
        self.assertIsNotNone(err_self)

        # 移到子孫底下
        _, _, err_desc, st_desc = pf.update_folder_in_tree(tree, f1['id'], parent_id=f3['id'])
        self.assertEqual(st_desc, 422)
        self.assertIsNotNone(err_desc)

        # 另建一條 6 層鏈，把 3 層子樹（f1->f2->f3）移到第 6 層底下 → 總深度 9 > 8 被擋
        chain_parent = None
        for i in range(6):
            node, tree, err = pf.create_folder_in_tree(tree, f'C{i+1}', parent_id=chain_parent)
            self.assertIsNone(err)
            chain_parent = node['id']
        _, _, err_deep, st_deep = pf.update_folder_in_tree(tree, f1['id'], parent_id=chain_parent)
        self.assertEqual(st_deep, 422)
        self.assertIsNotNone(err_deep)

    def test_name_and_meta_validation(self):
        tree = pf.default_tree()
        for bad_name in ('', '   ', 'a' * 61, 123, None):
            with self.subTest(bad_name=bad_name):
                _, _, err = pf.create_folder_in_tree(tree, bad_name)
                self.assertIsNotNone(err)

        f1, tree, err = pf.create_folder_in_tree(tree, '  我的資料夾  ')
        self.assertIsNone(err)
        self.assertEqual(f1['name'], '我的資料夾')

        cfg = em.default_disabled_config()
        # folder_id 存在時合法，不存在被拒絕
        attrs, m_err = em.validate_project_meta(
            {'folder_id': f1['id'], 'folder_order': 3},
            {'existing': 'keep'},
            cfg,
            valid_folder_ids={f1['id']},
        )
        self.assertIsNone(m_err)
        self.assertEqual(attrs['folder_id'], f1['id'])
        self.assertEqual(attrs['folder_order'], 3)
        self.assertEqual(attrs['existing'], 'keep')

        self.assertIsNotNone(em.validate_project_meta(
            {'folder_id': 'nonexistent'}, {}, cfg, valid_folder_ids={f1['id']},
        )[1])
        self.assertIsNotNone(em.validate_project_meta(
            {'folder_order': -1}, {}, cfg, valid_folder_ids={f1['id']},
        )[1])
        self.assertIsNotNone(em.validate_project_meta(
            {'folder_order': 100001}, {}, cfg, valid_folder_ids={f1['id']},
        )[1])
        self.assertIsNotNone(em.validate_project_meta(
            {'folder_order': True}, {}, cfg, valid_folder_ids={f1['id']},
        )[1])

        # null 清除 folder_id
        cleared, c_err = em.validate_project_meta({'folder_id': None}, attrs, cfg, valid_folder_ids={f1['id']})
        self.assertIsNone(c_err)
        self.assertNotIn('folder_id', cleared)


class ProjectFoldersRouteTests(unittest.TestCase):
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

        self.admin = User(username='editor', email='editor@example.test', role='admin', is_active=True)
        self.admin.set_password('Secret123')
        db.session.add(self.admin)
        db.session.commit()

        perms = {'studio.read', 'studio.write'}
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

    def _create_project(self, title='測試專案', stage='write'):
        r = self.api('post', '/projects', {'title': title, 'stage': stage})
        self.assertEqual(r.status_code, 201, r.get_json())
        return r.get_json()['project']

    def test_empty_tree_create_nested_rename_and_validation(self):
        r0 = self.api('get', '/project-folders')
        self.assertEqual(r0.status_code, 200)
        self.assertEqual(r0.get_json(), {'version': 0, 'folders': []})

        # 未知欄位 → 422
        bad_post = self.api('post', '/project-folders', {'name': 'A', 'unknown': 1})
        self.assertEqual(bad_post.status_code, 422)

        # 建立根資料夾與子資料夾
        r1 = self.api('post', '/project-folders', {'name': '  2026 節目  ', 'base_version': 0})
        self.assertEqual(r1.status_code, 201, r1.get_json())
        f1 = r1.get_json()['folder']
        self.assertEqual(f1['name'], '2026 節目')
        self.assertIsNone(f1['parent_id'])
        self.assertGreaterEqual(len(f1['id']), 12)
        self.assertEqual(r1.get_json()['version'], 1)

        r2 = self.api('post', '/project-folders', {'name': '第一季', 'parent_id': f1['id'], 'base_version': 1})
        self.assertEqual(r2.status_code, 201, r2.get_json())
        f2 = r2.get_json()['folder']
        self.assertEqual(f2['parent_id'], f1['id'])
        self.assertEqual(r2.get_json()['version'], 2)

        # 重新命名驗證失敗（空字串、超長、未知欄位）
        self.assertEqual(self.api('patch', f"/project-folders/{f2['id']}", {'name': '   '}).status_code, 422)
        self.assertEqual(self.api('patch', f"/project-folders/{f2['id']}", {'name': 'x' * 61}).status_code, 422)
        self.assertEqual(self.api('patch', f"/project-folders/{f2['id']}", {'name': 'OK', 'hack': True}).status_code, 422)

        # 重新命名成功
        r_ren = self.api('patch', f"/project-folders/{f2['id']}", {'name': 'Q1 精選', 'order': 5, 'base_version': 2})
        self.assertEqual(r_ren.status_code, 200, r_ren.get_json())
        self.assertEqual(r_ren.get_json()['folder']['name'], 'Q1 精選')
        self.assertEqual(r_ren.get_json()['folder']['order'], 5)
        self.assertEqual(r_ren.get_json()['version'], 3)

        # 循環搬移被擋
        r_cyc = self.api('patch', f"/project-folders/{f1['id']}", {'parent_id': f2['id'], 'base_version': 3})
        self.assertEqual(r_cyc.status_code, 422)

    def test_max_depth_and_version_conflict(self):
        parent_id = None
        version = 0
        for depth in range(1, pf.MAX_DEPTH + 1):
            r = self.api('post', '/project-folders', {'name': f'D{depth}', 'parent_id': parent_id, 'base_version': version})
            self.assertEqual(r.status_code, 201, r.get_json())
            parent_id = r.get_json()['folder']['id']
            version = r.get_json()['version']

        # 第 9 層被擋
        r9 = self.api('post', '/project-folders', {'name': 'D9', 'parent_id': parent_id, 'base_version': version})
        self.assertEqual(r9.status_code, 422)

        # 樂觀鎖衝突 → 409 與指定訊息
        conflict = self.api('post', '/project-folders', {'name': 'Stale', 'base_version': version - 1})
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.get_json()['message'], pf.CONFLICT_MESSAGE)

        conflict_patch = self.api('patch', f'/project-folders/{parent_id}', {'name': 'New', 'base_version': 0})
        self.assertEqual(conflict_patch.status_code, 409)
        self.assertEqual(conflict_patch.get_json()['message'], pf.CONFLICT_MESSAGE)

        conflict_del = self.api('delete', f'/project-folders/{parent_id}', {'base_version': 0})
        self.assertEqual(conflict_del.status_code, 409)
        self.assertEqual(conflict_del.get_json()['message'], pf.CONFLICT_MESSAGE)

    def test_delete_moves_children_and_projects_to_parent(self):
        r_root = self.api('post', '/project-folders', {'name': '母資料夾'})
        root_id = r_root.get_json()['folder']['id']
        r_mid = self.api('post', '/project-folders', {'name': '中層資料夾', 'parent_id': root_id})
        mid_id = r_mid.get_json()['folder']['id']
        r_leaf = self.api('post', '/project-folders', {'name': '葉子資料夾', 'parent_id': mid_id})
        leaf_id = r_leaf.get_json()['folder']['id']

        p1 = self._create_project('專案一')
        p2 = self._create_project('專案二')

        # 未知欄位在 DELETE 被擋
        self.assertEqual(self.api('delete', f'/project-folders/{mid_id}', {'extra': 1}).status_code, 422)

        # 用 move-projects 移進中層資料夾
        r_mv = self.api('post', '/project-folders/move-projects', {
            'project_ids': [p1['id'], p2['id']],
            'folder_id': mid_id,
            'base_version': r_leaf.get_json()['version'],
        })
        self.assertEqual(r_mv.status_code, 200, r_mv.get_json())
        self.assertEqual(r_mv.get_json()['moved_project_ids'], [p1['id'], p2['id']])

        # 刪除中層資料夾：leaf 與 p1、p2 都移到 root_id
        r_del_mid = self.api('delete', f'/project-folders/{mid_id}', {'base_version': r_mv.get_json()['version']})
        self.assertEqual(r_del_mid.status_code, 200, r_del_mid.get_json())
        body = r_del_mid.get_json()
        self.assertEqual(set(body['moved_project_ids']), {p1['id'], p2['id']})
        leaf_after = next(f for f in body['folders'] if f['id'] == leaf_id)
        self.assertEqual(leaf_after['parent_id'], root_id)

        p1_after = self.api('get', f"/projects/{p1['id']}").get_json()
        self.assertEqual(p1_after['attributes']['folder_id'], root_id)

        # 刪除根資料夾：leaf 與專案移到根目錄（parent_id = None，attributes 無 folder_id）
        r_del_root = self.api('delete', f'/project-folders/{root_id}', {'base_version': body['version']})
        self.assertEqual(r_del_root.status_code, 200, r_del_root.get_json())
        body2 = r_del_root.get_json()
        self.assertEqual(set(body2['moved_project_ids']), {p1['id'], p2['id']})
        leaf_at_root = next(f for f in body2['folders'] if f['id'] == leaf_id)
        self.assertIsNone(leaf_at_root['parent_id'])

        p1_root = self.api('get', f"/projects/{p1['id']}").get_json()
        self.assertIsNone(p1_root['attributes'].get('folder_id'))

    def test_move_projects_and_meta_whitelist_when_matrix_disabled(self):
        # 確認集數矩陣停用
        self.assertFalse(self.api('get', '/episode-matrix/config').get_json()['config']['enabled'])

        f1 = self.api('post', '/project-folders', {'name': '系列 A'}).get_json()['folder']
        p1 = self._create_project('文章 1')
        p2 = self._create_project('文章 2')

        # PATCH /projects/<id>/meta 即使矩陣停用也能寫入 folder_id 與 folder_order
        ok = self.api('patch', f"/projects/{p1['id']}/meta", {
            'meta': {'folder_id': f1['id'], 'folder_order': 10},
        })
        self.assertEqual(ok.status_code, 200, ok.get_json())
        self.assertEqual(ok.get_json()['project']['attributes']['folder_id'], f1['id'])
        self.assertEqual(ok.get_json()['project']['attributes']['folder_order'], 10)

        # 不存在的資料夾被拒絕
        bad_f = self.api('patch', f"/projects/{p1['id']}/meta", {
            'meta': {'folder_id': 'no-such-folder'},
        })
        self.assertEqual(bad_f.status_code, 422)

        # 非法 folder_order 被拒絕
        self.assertEqual(self.api('patch', f"/projects/{p1['id']}/meta", {'meta': {'folder_order': 100001}}).status_code, 422)
        self.assertEqual(self.api('patch', f"/projects/{p1['id']}/meta", {'meta': {'folder_order': -1}}).status_code, 422)

        # move-projects 批次搬移驗證：未知鍵、不存在專案、不存在資料夾、樂觀鎖衝突
        self.assertEqual(self.api('post', '/project-folders/move-projects', {
            'project_ids': [p2['id']], 'folder_id': f1['id'], 'extra': 1,
        }).status_code, 422)
        self.assertEqual(self.api('post', '/project-folders/move-projects', {
            'project_ids': [999999], 'folder_id': f1['id'],
        }).status_code, 422)
        self.assertEqual(self.api('post', '/project-folders/move-projects', {
            'project_ids': [p2['id']], 'folder_id': 'missing',
        }).status_code, 422)
        self.assertEqual(self.api('post', '/project-folders/move-projects', {
            'project_ids': [p2['id']], 'folder_id': f1['id'], 'base_version': 999,
        }).status_code, 409)

        # 合法 move-projects：接在 p1 (order 10) 之後 → order 11
        mv = self.api('post', '/project-folders/move-projects', {
            'project_ids': [p2['id']], 'folder_id': f1['id'], 'base_version': 1,
        })
        self.assertEqual(mv.status_code, 200, mv.get_json())
        p2_after = self.api('get', f"/projects/{p2['id']}").get_json()
        self.assertEqual(p2_after['attributes']['folder_id'], f1['id'])
        self.assertEqual(p2_after['attributes']['folder_order'], 11)

        # 移回根目錄（folder_id: null）
        mv_root = self.api('post', '/project-folders/move-projects', {
            'project_ids': [p1['id'], p2['id']], 'folder_id': None, 'base_version': mv.get_json()['version'],
        })
        self.assertEqual(mv_root.status_code, 200, mv_root.get_json())
        self.assertIsNone(self.api('get', f"/projects/{p1['id']}").get_json()['attributes'].get('folder_id'))

    def test_compact_projects_list_and_default_unchanged(self):
        f1 = self.api('post', '/project-folders', {'name': 'Podcast'}).get_json()['folder']

        # 建立 25 筆非封存專案（超過預設分頁 20）＋ 1 筆封存專案
        created = []
        for i in range(25):
            p = self._create_project(f'集數 {i+1:02d}')
            created.append(p)
        archived = self._create_project('已封存舊專案', stage='archived')

        self.api('patch', f"/projects/{created[0]['id']}/meta", {
            'meta': {
                'episode_code': 'EP2026-W15-01',
                'target_week': '2026-W15',
                'folder_id': f1['id'],
                'folder_order': 2,
            },
        })

        # 預設模式維持分頁 20 筆與原有結構
        default_res = self.api('get', '/projects').get_json()
        self.assertIn('pagination', default_res)
        self.assertEqual(len(default_res['projects']), 20)
        self.assertEqual(default_res['pagination']['total'], 25)
        self.assertIn('document_counts', default_res['projects'][0])

        # compact=1 一次回傳全部 25 筆非封存專案，無 pagination，僅輕量欄位，矩陣停用時無 progress
        compact_res = self.api('get', '/projects?compact=1').get_json()
        self.assertNotIn('pagination', compact_res)
        self.assertEqual(len(compact_res['projects']), 25)
        first = next(p for p in compact_res['projects'] if p['id'] == created[0]['id'])
        self.assertEqual(set(first.keys()), {
            'id', 'title', 'stage', 'created_at', 'updated_at',
            'episode_code', 'target_week', 'target_publish_at',
            'folder_id', 'folder_order',
        })
        self.assertIsNotNone(first['created_at'])
        self.assertEqual(first['created_at'], created[0]['created_at'])
        self.assertEqual(first['episode_code'], 'EP2026-W15-01')
        self.assertEqual(first['target_week'], '2026-W15')
        self.assertEqual(first['folder_id'], f1['id'])
        self.assertEqual(first['folder_order'], 2)

        # include_archived=1 包含封存專案
        with_arch = self.api('get', '/projects?compact=1&include_archived=1').get_json()['projects']
        self.assertEqual(len(with_arch), 26)
        self.assertTrue(any(p['id'] == archived['id'] for p in with_arch))

        # q 搜尋支援比對 episode_code
        by_code = self.api('get', '/projects?compact=1&q=W15-01').get_json()['projects']
        self.assertEqual([p['id'] for p in by_code], [created[0]['id']])

        # 啟用集數矩陣後 compact=1 附帶 progress
        small_cfg = {
            'enabled': True,
            'master_language': 'zh-TW',
            'languages': [{'code': 'zh-TW', 'label': '繁中', 'owner': '', 'active': True}],
            'platforms': [{'code': 'podcast', 'label': 'Podcast', 'slots': 1, 'lead_days': 0}],
            'language_platforms': {'zh-TW': ['podcast']},
        }
        self.assertEqual(self.api('put', '/episode-matrix/config', small_cfg).status_code, 200)
        compact_enabled = self.api('get', '/projects?compact=1').get_json()['projects']
        row = next(p for p in compact_enabled if p['id'] == created[0]['id'])
        self.assertIn('progress', row)
        self.assertEqual(row['progress']['planned'], 1)


if __name__ == '__main__':
    unittest.main()
