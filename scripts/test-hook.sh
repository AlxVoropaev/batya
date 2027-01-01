#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp .githooks/pre-commit "$tmp/"
cp .gitleaks.toml "$tmp/"
cd "$tmp"
git init -q
git config user.name test
git config user.email test@example.invalid
git config commit.gpgsign false
git config core.hooksPath "$tmp"

# Stage a synthetic token, then replace it only in the working tree.
for prefix in ghp_ sk-proj_; do
  printf 'token = "%s%s"\n' "$prefix" "$(openssl rand -hex 18)" > sample
  git add sample
  echo clean > sample
  if git commit -qm blocked >output 2>&1; then
    echo 'The hook let a token through' >&2
    exit 1
  fi
  grep -qi 'leaks found' output
  if grep -q "$prefix" output; then exit 1; fi
done

git add sample
git commit -qm clean
echo 'Gitleaks rejected staged tokens and accepted the clean commit.'
