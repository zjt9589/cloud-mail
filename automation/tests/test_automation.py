import copy
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

AUTOMATION = Path(__file__).resolve().parents[1]


def module(name):
    spec = importlib.util.spec_from_file_location(name, AUTOMATION / f"{name}.py")
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


prepare = module("prepare")


class ProductionConfigTests(unittest.TestCase):
    def setUp(self):
        self.production = json.loads((AUTOMATION / "production.json").read_text())
        self.original = {
            "name": "cloud-mail", "main": "src/index.js",
            "assets": {"directory": "dist", "run_worker_first": ["/proxy", "/realtime"]},
            "durable_objects": {"bindings": [{"name": "ws", "class_name": "MailHub"}, {"name": "future", "class_name": "NewClass"}]},
            "migrations": [{"tag": "v1", "new_sqlite_classes": ["MailHub"]}],
            "d1_databases": [{"binding": "db", "database_id": "placeholder", "remote": True}, {"binding": "other", "database_id": "new"}],
            "triggers": {"crons": ["0 * * * *"]},
        }

    def test_override_keeps_upstream_additions_and_production_identity(self):
        before = copy.deepcopy(self.original)
        result = prepare.build_config(self.original, self.production, AUTOMATION.parent, {"commit": "a" * 40})
        self.assertEqual(self.original, before)
        self.assertTrue(result["keep_vars"])
        self.assertFalse(result["workers_dev"])
        self.assertEqual(result["routes"], [{"pattern": "mysu7.us.ci", "custom_domain": True}])
        self.assertEqual(result["d1_databases"][0]["database_id"], self.production["d1"]["database_id"])
        self.assertTrue(result["d1_databases"][0]["remote"])
        self.assertEqual(result["d1_databases"][1], self.original["d1_databases"][1])
        self.assertEqual(result["durable_objects"], self.original["durable_objects"])
        self.assertEqual(result["migrations"], self.original["migrations"])
        self.assertEqual(result["triggers"], self.original["triggers"])
        self.assertIn("/api/*", result["assets"]["run_worker_first"])

    def test_upstream_changes_to_runtime_identity_stop_deploy(self):
        for patch in [{"name": "other"}, {"durable_objects": {"bindings": []}}, {"vars": {"jwt_secret": "new"}}]:
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                prepare.build_config({**self.original, **patch}, self.production, AUTOMATION.parent, {})

    def test_actual_schema_contract_includes_new_fields_and_indexes(self):
        contract, sources = prepare.schema_contract(AUTOMATION.parent)
        self.assertGreaterEqual(len(contract["tables"]), 12)
        setting = next(t for t in contract["tables"] if t["name"] == "setting")
        self.assertIn("login_verify_count", setting["columns"])
        self.assertIn("idx_email_user_create_time", contract["indexes"])
        self.assertIn("init", sources)


class UpstreamSyncTests(unittest.TestCase):
    def setUp(self):
        self.sync = module("sync")
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.git("init", "-b", "main")
        self.git("config", "user.name", "automation-test")
        self.git("config", "user.email", "automation-test@example.invalid")
        self.write("app.txt", "base\n")
        self.write(".github/workflows/deploy.yml", "upstream workflow\n")
        self.commit("base")
        self.git("branch", "upstream")
        self.write(".github/workflows/deploy.yml", "fork workflow\n")
        self.write("automation/upstream.json", json.dumps({"commit": self.head()}))
        self.write("automation/production.json", "fork production\n")
        self.write("DEPLOYMENT.md", "fork instructions\n")
        self.commit("fork settings")

    def git(self, *args, check=True):
        return self.sync.git(self.root, *args, check=check)

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def commit(self, message):
        self.git("add", ".")
        self.git("commit", "-m", message)

    def head(self):
        return self.git("rev-parse", "HEAD").stdout.strip()

    def update(self, files):
        self.git("switch", "upstream")
        for name, text in files.items():
            if text is None:
                self.git("rm", name)
            else:
                self.write(name, text)
        self.commit("new upstream")
        self.git("switch", "main")

    def test_no_update_does_not_create_commit(self):
        before = self.head()
        result = self.sync.prepare_merge(self.root, "upstream")
        self.assertFalse(result["changed"])
        self.assertEqual(self.head(), before)

    def test_merge_preserves_conflicting_and_new_protected_files(self):
        self.update({"app.txt": "new application\n", ".github/workflows/deploy.yml": "new upstream workflow\n", ".github/workflows/extra.yml": "unexpected deploy workflow\n", "automation/production.json": "unexpected production\n"})
        result = self.sync.prepare_merge(self.root, "upstream")
        self.assertTrue(result["changed"])
        self.assertEqual((self.root / "app.txt").read_text(), "new application\n")
        self.assertEqual((self.root / ".github/workflows/deploy.yml").read_text(), "fork workflow\n")
        self.assertFalse((self.root / ".github/workflows/extra.yml").exists())
        self.assertEqual((self.root / "automation/production.json").read_text(), "fork production\n")
        self.assertEqual(json.loads((self.root / "automation/upstream.json").read_text())["commit"], self.git("rev-parse", "upstream").stdout.strip())
        self.assertEqual(self.git("merge-base", "--is-ancestor", "upstream", "HEAD").returncode, 0)

    def test_upstream_deletion_does_not_delete_fork_workflow(self):
        self.update({".github/workflows/deploy.yml": None})
        self.sync.prepare_merge(self.root, "upstream")
        self.assertEqual((self.root / ".github/workflows/deploy.yml").read_text(), "fork workflow\n")

    def test_real_application_conflict_aborts_without_moving_head(self):
        self.write("app.txt", "fork app\n")
        self.commit("fork app change")
        before = self.head()
        self.update({"app.txt": "upstream app\n"})
        with self.assertRaisesRegex(RuntimeError, "Application merge conflicts"):
            self.sync.prepare_merge(self.root, "upstream")
        self.assertEqual(self.head(), before)
        self.assertEqual((self.root / "app.txt").read_text(), "fork app\n")
        self.assertFalse(self.git("diff", "--name-only", "--diff-filter=U").stdout.strip())

    def test_new_destructive_migration_stops_before_merge(self):
        before = self.head()
        self.update({"mail-worker/src/init/next.js": "db.prepare(`DROP TABLE email`);\n"})
        with self.assertRaisesRegex(RuntimeError, "destructive"):
            self.sync.prepare_merge(self.root, "upstream")
        self.assertEqual(self.head(), before)

    def test_reviewed_index_cleanup_can_sync_with_new_schema(self):
        self.update({"mail-worker/src/init/init.js": (
            "\tdb.prepare('DROP INDEX IF EXISTS idx_email_name_nocase'),\n"
            "\tdb.prepare('DROP INDEX IF EXISTS idx_email_subject_nocase'),\n"
            "\tc.env.db.prepare('DROP INDEX IF EXISTS idx_user_email_nocase'),\n"
            "\tdb.prepare('CREATE INDEX IF NOT EXISTS idx_cache_expire_time ON cache(expire_time)')\n"
        )})
        self.assertTrue(self.sync.prepare_merge(self.root, "upstream")["changed"])
        self.assertFalse(self.sync.prepare_merge(self.root, "upstream")["changed"])

    def test_index_review_cannot_cover_other_drops_statements_or_files(self):
        header = "diff --git a/mail-worker/src/init/init.js b/mail-worker/src/init/init.js\n"
        reviewed = "+db.prepare('DROP INDEX IF EXISTS idx_email_name_nocase'),"
        for extra in [
            "+db.prepare('DROP INDEX IF EXISTS idx_user_email_unique_nocase'),",
            "+db.prepare('DROP INDEX IF EXISTS idx_email_name_nocase; DELETE FROM email'),",
            reviewed + " db.prepare('DROP TABLE email'),",
            reviewed + "\n+DROP COLUMN subject",
            reviewed + "\ndiff --git a/other.sql b/other.sql\n" + reviewed,
        ]:
            with self.subTest(extra=extra), self.assertRaisesRegex(RuntimeError, "destructive"):
                self.sync.reject_destructive_migrations(header + extra)

    def test_delete_and_multiline_drop_are_rejected_but_add_is_allowed(self):
        for diff in ["+DELETE FROM email", "+ALTER TABLE email\n+DROP COLUMN subject", "+DROP COLUMN subject", "+DELETE", "+TRUNCATE TABLE email"]:
            with self.subTest(diff=diff), self.assertRaisesRegex(RuntimeError, "destructive"):
                self.sync.reject_destructive_migrations(diff)
        self.sync.reject_destructive_migrations("+ALTER TABLE email ADD COLUMN sender TEXT")

    def test_changed_second_line_of_existing_alter_statement_is_rejected(self):
        self.write("mail-worker/src/init/next.js", "db.prepare(`ALTER TABLE email\nADD COLUMN legacy TEXT`);\n")
        self.commit("existing multiline migration")
        self.git("branch", "-f", "upstream", "HEAD")
        self.update({"mail-worker/src/init/next.js": "db.prepare(`ALTER TABLE email\nDROP COLUMN legacy`);\n"})
        with self.assertRaisesRegex(RuntimeError, "destructive"):
            self.sync.prepare_merge(self.root, "upstream")

    def test_manual_validation_commit_is_explicit_and_optional(self):
        before = self.head()
        result = self.sync.prepare_merge(self.root, "upstream", verify_chain=True)
        self.assertTrue(result["changed"])
        self.assertNotEqual(before, result["commit"])
        self.assertIn("Verify automatic update", self.git("log", "-1", "--format=%s").stdout)
        self.assertFalse(self.sync.prepare_merge(self.root, "upstream")["changed"])


if __name__ == "__main__":
    unittest.main()
