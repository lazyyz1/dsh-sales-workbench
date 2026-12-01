#!/usr/bin/env bash
# Daily online backup of the workbench data directory and /etc/dsh-sales.
# SQLite files are copied with the online backup API, so the service keeps running.
set -euo pipefail
umask 077
src=${DSH_BACKUP_SOURCE:-/var/lib/dsh-sales}
root=${DSH_BACKUP_ROOT:-/backup/dsh-sales}
keep=${DSH_BACKUP_KEEP_DAYS:-14}
etc=${DSH_BACKUP_ETC:-/etc/dsh-sales}
mount=${DSH_BACKUP_REQUIRE_MOUNT:-/backup}
fail() { printf '%s\n' "$1" >&2; exit 1; }

[[ -z "$mount" ]] || mountpoint -q -- "$mount" || fail "$mount is not mounted"
[[ -d "$src" ]] || fail "Missing $src"
[[ "$keep" =~ ^[0-9]+$ && "$keep" -ge 1 ]] || fail 'DSH_BACKUP_KEEP_DAYS must be a positive integer'
command -v sqlite3 >/dev/null || fail 'Install sqlite3'
command -v rsync >/dev/null || fail 'Install rsync'

stamp=$(date +%Y%m%d-%H%M%S)
mkdir -p -- "$root"
chmod 0700 -- "$root"
find "$root" -mindepth 1 -maxdepth 1 -name '.partial-*' -exec rm -rf -- {} +
work="$root/.partial-$stamp"
mkdir -- "$work"

rsync -a --exclude='*-wal' --exclude='*-shm' --exclude='*-journal' --exclude='node_modules/' -- "$src/" "$work/data/"
count=0
while IFS= read -r -d '' file; do
  [[ "$(head -c 15 -- "$file" | tr -d '\0')" == 'SQLite format 3' ]] || continue
  target="$work/data/${file#"$src"/}"
  rm -f -- "$target"
  [[ "$target" != *"'"* && "$file" != -* ]] || fail "Unsupported path: ${file#"$src"/}"
  sqlite3 "$file" '.timeout 30000' ".backup '$target'"
  [[ "$(sqlite3 "$target" 'PRAGMA quick_check;')" == ok ]] || fail "Integrity check failed: ${file#"$src"/}"
  count=$((count + 1))
done < <(find "$src" -path '*/node_modules' -prune -o -type f -size +0 -print0)
[[ -d "$etc" ]] && cp -a -- "$etc" "$work/etc"
(cd -- "$work" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 -r sha256sum) > "$work/SHA256SUMS"
mv -- "$work" "$root/$stamp"
find "$root" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +"$keep" -exec rm -rf -- {} +
printf 'Backup %s: %d SQLite databases, %s\n' "$stamp" "$count" "$(du -sh -- "$root/$stamp" | cut -f1)"
