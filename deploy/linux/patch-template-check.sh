#!/usr/bin/env bash
# usage: patch-template-check.sh TEMPLATE PROFILE_FILE
# The profile cordis.patch.yml must start with the shipped template byte for byte.
# Harness may append its own top-level entries (for example UI settings), but it must not
# edit, remove or extend the shipped entries.
set -euo pipefail
template=$1
file=$2
size=$(wc -c < "$template")
head -c "$size" -- "$file" | cmp -s -- - "$template" || exit 1
rest=$(tail -c +"$((size + 1))" -- "$file")
[[ -z "$rest" || "$rest" == '- '* ]]
