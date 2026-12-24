"""Run with python3 -B tests/backup_observe_test.py on Linux with rsync."""
import contextlib
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/linux/backup'))
import backup_observe as job


class BackupTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.src = self.base / 'src'
        self.disk = self.base / 'dest'
        self.disk.mkdir()
        self.etc = self.base / 'etc'
        self.etc.mkdir()
        self.now = datetime(2026, 12, 23, 3, 30)
        (self.etc / 'core.json').write_text('{}')
        (self.etc / 'core.env').write_text('fixture')
        for name in job.REQUIRED + job.STATIC[3:]:
            p = self.src / name
            p.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(p)
            conn.execute('CREATE TABLE demo (id INTEGER)')
            conn.close()
        for name in job.STATIC[:3]:
            p = self.src / name
            p.mkdir(parents=True)
            (p / 'history').write_text('legacy')
        self.media = self.src / 'data/recordings'
        self.media.mkdir()
        (self.media / 'a.wav').write_bytes(b'voice')
        (self.media / '.upload-half').write_bytes(b'partial')
        self.root = self.disk / 'dsh-sales'
        self.root.mkdir()

    def run_job(self, days=0):
        with contextlib.redirect_stdout(io.StringIO()):
            return job.backup(self.src, self.etc, self.disk, self.now + timedelta(days=days))

    def test_verified_snapshots_preserve_wal_and_reuse_only_recordings(self):
        db = sqlite3.connect(self.src / job.REQUIRED[0])
        self.addCleanup(db.close)
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('INSERT INTO demo VALUES (42)')
        db.commit()
        (self.src / 'pre-v2-new').write_text('unlisted')
        one, two = self.run_job(), self.run_job(1)
        for point in (one, two):
            job.verify_set(point)
            self.assertTrue((point / 'data/pre-v2-new').exists())
            self.assertFalse((point / 'data/data/recordings/.upload-half').exists())
            self.assertTrue(all(not (point / 'data' / k).exists() for k in job.STATIC))
            conn = sqlite3.connect((point / 'data' / job.REQUIRED[0]).as_uri()+'?immutable=1', uri=True)
            self.assertEqual(conn.execute('SELECT * FROM demo').fetchall(), [(42,)])
            conn.close()
        self.assertFalse(os.path.samefile(one/'data'/job.REQUIRED[0], two/'data'/job.REQUIRED[0]))
        self.assertTrue(os.path.samefile(one/'data/data/recordings/a.wav', two/'data/data/recordings/a.wav'))

    def test_archive_damage_falls_back_and_blocks_verification(self):
        one = self.run_job()
        (self.disk/job.VAULT/'data'/job.STATIC[0]/'history').write_text('bad')
        with self.assertRaises(RuntimeError):
            job.verify_set(one)
        two = self.run_job(1)
        self.assertFalse((two/'STATIC.json').exists())
        self.assertTrue(all((two/'data'/k).exists() for k in job.STATIC))
        job.verify_set(two)

    def test_changed_static_is_backed_up_in_full(self):
        self.run_job()
        (self.src/job.STATIC[1]/'history').write_text('unique')
        two = self.run_job(1)
        self.assertEqual((two/'data'/job.STATIC[1]/'history').read_text(), 'unique')

    def test_no_expiry_or_partial_removal_even_after_7_days(self):
        old = self.root / '20240101-000000'
        old.mkdir()
        (old/'SHA256SUMS').write_text('unverified')
        partial = self.root / '.partial-old'
        partial.mkdir()
        for i in range(22):
            self.run_job(i)
        results = sorted((self.disk/'sales-observation').glob('*.json'))
        self.assertEqual(len(results), 22)
        report = json.loads(results[-1].read_text())
        self.assertEqual(report['protected_days'], 15)
        self.assertEqual(report['deleted'], 0)
        self.assertIn(old.name, report['age_review_only'])
        self.assertEqual(len(list(self.root.iterdir())), 24)

    def test_missing_required_db_no_publish(self):
        (self.src/job.REQUIRED[0]).rename(self.src/'unknown')
        with self.assertRaises(RuntimeError):
            self.run_job()
        self.assertEqual(list(job.dated(self.root)), [])

    def test_duplicate_snapshot_and_modified_file(self):
        first = self.run_job()
        with self.assertRaises(RuntimeError):
            self.run_job()
        (first/'etc/core.env').write_text('tampered')
        with self.assertRaises(RuntimeError):
            job.verify_set(first)

    def test_symlink_not_followed(self):
        (self.src/'external').symlink_to(self.etc, target_is_directory=True)
        with self.assertRaises(RuntimeError):
            self.run_job()
        self.assertEqual(list(job.dated(self.root)), [])

    def test_empty_migration_wal_and_non_sqlite_config_name(self):
        with sqlite3.connect(self.src / job.COLD_DB) as db:
            db.execute('CREATE TABLE cold (id INTEGER)')
        db.close()
        for side, size in zip(job.COLD_AUX, (0, 32768)):
            (self.src / side).write_bytes(bytes(size))
        config = self.src / job.CONFIG_COPY
        config.parent.mkdir()
        config.write_text('retain')
        first = self.run_job()
        job.verify_set(first)
        archive = self.disk / job.VAULT / 'data'
        self.assertEqual((archive/job.CONFIG_COPY).read_text(), 'retain')
        self.assertTrue(all(not (archive/key).exists() for key in job.COLD_AUX))
        self.assertTrue((first/'STATIC.json').is_file())

    def test_nonempty_migration_wal_uses_full_online_backup(self):
        config = self.src / job.CONFIG_COPY
        config.parent.mkdir()
        config.write_text('retain')
        live = sqlite3.connect(self.src / job.COLD_DB)
        self.addCleanup(live.close)
        live.execute('PRAGMA journal_mode=WAL')
        live.execute('CREATE TABLE cold (id INTEGER)')
        live.execute('INSERT INTO cold VALUES (17)')
        live.commit()
        first = self.run_job()
        self.assertFalse((first/'STATIC.json').exists())
        self.assertEqual((first/'data'/job.CONFIG_COPY).read_text(), 'retain')
        copy = sqlite3.connect((first/'data'/job.COLD_DB).as_uri()+'?immutable=1', uri=True)
        self.assertEqual(copy.execute('SELECT id FROM cold').fetchone(), (17,))
        copy.close()


if __name__ == '__main__':
    unittest.main()
