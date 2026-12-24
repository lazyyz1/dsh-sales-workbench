#!/usr/bin/env python3
"""Nightly backup with a verified static archive. Observations never expire files."""
from pathlib import Path
from datetime import datetime
import fcntl
import hashlib
import json
import os
import re
import sqlite3
import stat
import subprocess
import tempfile
import time

STATIC = (
    'pre-v2-20261208-165959',
    'pre-cand-20261214-0938',
    'data/collector-release',
    'data/workbench.sqlite.bak-2026-12-08T09-00-48-862Z',
    'data/workbench.sqlite.bak-2026-12-14T01-39-00-365Z',
)
DATE = '%Y%m%d-%H%M%S'
VAULT = 'sales-static-1223-v1'
REQUIRED = ('data/workbench.sqlite', 'intake/intake-master.sqlite',
            'hr-data/workbench.sqlite3', 'data/wecom-notifications.sqlite',
            'data/customer-analysis-calls.sqlite')
COLD_DB = STATIC[1] + '/workbench.sqlite'
COLD_AUX = (COLD_DB + '-wal', COLD_DB + '-shm')
# An old config named core.json.pre-work-journal is not a rollback journal.
CONFIG_COPY = STATIC[1] + '/etc-dsh-sales/core.json.pre-work-journal'
SKIP = ('--exclude=node_modules/', '--include=/' + CONFIG_COPY,
        '--exclude=*-wal', '--exclude=*-shm', '--exclude=*-journal')


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def ordinary(path):
    return path.is_file() and path.resolve() == path


def entries(folder):
    def fail(error):
        raise error
    for root, dirs, files in os.walk(folder, onerror=fail):
        for name in sorted(dirs + files):
            p = Path(root) / name
            require(not p.is_symlink() and p.lstat().st_dev == folder.stat().st_dev,
                    'unexpected link or mount')
            require(p.is_dir() or p.is_file(), 'unexpected file type')
            if p.is_file():
                yield p


def sums(folder):
    paths = sorted(p for p in entries(folder) if p != folder / 'SHA256SUMS')
    rows = []
    for path in paths:
        name = path.relative_to(folder).as_posix()
        require(not any(ch in name for ch in '\n\r\\'), 'unsupported name')
        rows.append(f'{digest(path)}  ./{name}\n')
    return ''.join(rows).encode()


def verify(folder):
    manifest = folder / 'SHA256SUMS'
    require(ordinary(manifest) and manifest.stat().st_size and sums(folder) == manifest.read_bytes(),
            'backup manifest mismatch')


def seal(folder):
    with (folder / 'SHA256SUMS').open('xb') as out:
        out.write(sums(folder))
    verify(folder)


def is_sqlite(path):
    with path.open('rb') as stream:
        return stream.read(16) == b'SQLite format 3\0'


def check_database(path):
    db = sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)
    try:
        require(db.execute('PRAGMA quick_check').fetchall() == [('ok',)], 'invalid SQLite copy')
    finally:
        db.close()


def static_state(src):
    # Only this exact list is eligible. New historical files stay in the normal backup.
    state = {}
    for key in STATIC:
        p = src / key
        require(p.resolve() == p and p.exists(), 'missing or linked static source')
        for side in ('-wal', '-shm', '-journal'):
            require(not os.path.lexists(str(p) + side), 'active SQLite sidecar')
        for f in entries(p) if p.is_dir() else [p]:
            rel = f.relative_to(src).as_posix()
            if rel in COLD_AUX:
                db = src / COLD_DB
                wal = src / (COLD_DB + '-wal')
                require(ordinary(db) and is_sqlite(db) and ordinary(wal)
                        and wal.stat().st_size == 0, 'nonempty or unknown migration WAL')
                continue
            require(ordinary(f) and (rel == CONFIG_COPY or not f.name.endswith(('-wal', '-shm', '-journal'))),
                    'active or unusual static file')
            info = f.stat()
            state[f.relative_to(src).as_posix()] = (
                info.st_size, info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode), digest(f))
    require(state, 'empty static archive')
    return state


def archive(src, disk):
    vault = disk / VAULT
    original = static_state(src)
    if not os.path.lexists(vault):
        draft = Path(tempfile.mkdtemp(prefix='.static-pending-', dir=disk))
        (draft / 'data').mkdir()
        subprocess.run(['rsync', '-aR', *('--exclude=/' + k for k in COLD_AUX),
                        '--', *STATIC, str(draft / 'data') + '/'],
                       cwd=src, check=True)
        require(static_state(draft / 'data') == original, 'static archive copy mismatch')
        for p in entries(draft / 'data'):
            if is_sqlite(p):
                check_database(p)
        seal(draft)
        draft.rename(vault)
    require(vault.resolve() == vault and vault.stat().st_dev == disk.stat().st_dev, 'archive path')
    verify(vault)
    require(static_state(vault / 'data') == original, 'static source changed')
    return {'archive': VAULT, 'sha256': digest(vault / 'SHA256SUMS'), 'paths': list(STATIC)}


def database_copy(source, dest):
    require(ordinary(source) and dest.parent.resolve() == dest.parent, 'unsafe database path')
    tmp = dest.parent / ('.online-' + dest.name)
    require(not os.path.lexists(tmp), 'database stage exists')
    reader = sqlite3.connect(source.as_uri() + '?mode=ro', uri=True, timeout=30)
    try:
        writer = sqlite3.connect(tmp)
        deadline = time.monotonic() + 120
        def limit(status, remaining, total):
            if time.monotonic() > deadline:
                raise TimeoutError('online backup deadline')
        try:
            reader.backup(writer, pages=256, progress=limit)
        finally:
            writer.close()
    finally:
        reader.close()
    check_database(tmp)
    tmp.replace(dest)  # Only replaces the rsync copy in our new staging directory.


def dated(root):
    for p in sorted(root.iterdir()):
        if p.is_symlink() or not p.is_dir() or not re.fullmatch(r'20\d{6}-\d{6}', p.name):
            continue
        try:
            t = datetime.strptime(p.name, DATE)
        except ValueError:
            continue
        if ordinary(p / 'SHA256SUMS') and (p / 'SHA256SUMS').stat().st_size:
            yield t, p


def observe(root, now):
    # Age is only a review signal. A manifest's presence does not prove recoverability.
    retained_days = set()
    flagged = []
    points = list(dated(root))
    for t, p in reversed(points):
        if t > now or len(retained_days) < 15 or (now.date() - t.date()).days <= 14:
            if t <= now:
                retained_days.add(t.date())
        else:
            flagged.append(p.name)
    return dict(mode='report-only', deleted=0, dated_snapshots=len(points),
                protected_days=len(retained_days), age_review_only=flagged,
                manual_and_release='protected', partial='protected')


def backup(src, config, disk, now, dropins=None):
    for d in (src, config, disk):
        require(d.is_dir() and d.resolve() == d, 'invalid root')
    require(not any(p.is_relative_to(q) or q.is_relative_to(p)
                    for p, q in ((disk, src), (disk, config), (src, config))), 'overlap')
    root = disk / 'dsh-sales'
    root.mkdir(mode=0o700, exist_ok=True)
    require(root.resolve() == root and root.stat().st_dev == disk.stat().st_dev, 'snapshot root')
    target = root / now.strftime(DATE)
    require(not os.path.lexists(target), 'snapshot already exists')
    prior = [p for t, p in dated(root) if t < now]
    stage = Path(tempfile.mkdtemp(prefix='.pending-', dir=root))
    try:
        ref = archive(src, disk)
    except (OSError, RuntimeError, subprocess.SubprocessError, sqlite3.Error) as error:
        # If the archive is lost or the source changes, preserve everything this time.
        reason = str(error) if type(error) is RuntimeError else type(error).__name__
        print('Static archive unavailable, using full backup:', reason, flush=True)
        ref = None
    args = ['rsync', '-a', '--exclude=/data/recordings/', *SKIP]
    if ref:
        args.extend('--exclude=/' + item for item in STATIC)
    data = stage / 'data'
    subprocess.run([*args, '--', str(src) + '/', str(data) + '/'], check=True)
    recording = src / 'data/recordings'
    if os.path.lexists(recording):
        require(recording.is_dir() and recording.resolve() == recording, 'bad recording path')
        dest = data / 'data/recordings'
        require(dest.resolve() == dest, 'bad recording target')
        dest.mkdir(parents=True, exist_ok=True)
        old = prior[-1] / 'data/data/recordings' if prior else None
        link = ['--link-dest=' + str(old)] if old and old.resolve() == old and old.is_dir() else []
        subprocess.run(['rsync', '-a', '--checksum', '--exclude=.upload-*', *link, '--',
                        str(recording) + '/', str(dest) + '/'], check=True)
    # Discover databases in the filtered *copy*. Exclusions cannot reappear via a second scan.
    databases = []
    for copy in list(entries(data)):
        key = copy.relative_to(data)
        if key.parts[:2] == ('data', 'recordings'):
            continue
        if is_sqlite(copy):
            database_copy(src / key, copy)
            databases.append(str(key))
    require(set(REQUIRED).issubset(databases), 'missing required SQLite backup')
    subprocess.run(['rsync', '-a', '--', str(config) + '/', str(stage / 'etc') + '/'], check=True)
    require(ordinary(stage / 'etc/core.json') and ordinary(stage / 'etc/core.env'), 'missing config')
    if dropins is not None:
        require(dropins.is_dir() and dropins.resolve() == dropins, 'missing Core service settings')
        subprocess.run(['rsync', '-a', '--', str(dropins) + '/', str(stage / 'core.service.d') + '/'], check=True)
        if (stage / 'core.service.d/followup-hold-318.conf').exists():
            require(ordinary(stage / 'etc/followup-hold-318.json'), 'missing hold list')
    if ref:
        require(static_state(src) == static_state(disk / VAULT / 'data'), 'static source changed mid-run')
        (stage / 'STATIC.json').write_text(json.dumps(ref) + '\n')
    (stage / 'BACKUP.json').write_text(json.dumps(dict(version=1, databases=sorted(databases))) + '\n')
    seal(stage)
    stage.rename(target)
    report = observe(root, now)
    report.update(snapshot=target.name, database_count=len(databases),
                  static=VAULT if ref else 'included-in-full',
                  bytes=sum(p.stat().st_size for p in entries(target)))
    reports = disk / 'sales-observation'
    reports.mkdir(mode=0o700, exist_ok=True)
    require(reports.resolve() == reports, 'unsafe report path')
    with (reports / (target.name + '.json')).open('x') as out:
        json.dump(report, out, indent=2)
    print(json.dumps(report), flush=True)
    return target


def verify_set(point):
    verify(point)
    ref = point / 'STATIC.json'
    if ref.exists():
        info = json.loads(ref.read_text())
        require(info['archive'] == VAULT and info['paths'] == list(STATIC), 'unknown archive')
        vault = point.parent.parent / VAULT
        require(vault.resolve() == vault and digest(vault / 'SHA256SUMS') == info['sha256'], 'archive changed')
        verify(vault)
    for db in json.loads((point / 'BACKUP.json').read_text())['databases']:
        path = point / 'data' / db
        require(ordinary(path) and path.resolve().is_relative_to(point / 'data'), 'database path')
        check_database(path)


if __name__ == '__main__':
    os.umask(0o077)
    src, disk = Path('/var/lib/dsh-sales'), Path('/backup')
    require(src.is_mount() and disk.is_mount() and disk.stat().st_dev != src.stat().st_dev,
            'sales or backup volume not mounted')
    with (disk / '.sales-backup-observe.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        backup(src, Path('/etc/dsh-sales'), disk, datetime.now(),
               Path('/etc/systemd/system/dsh-sales-core.service.d'))
