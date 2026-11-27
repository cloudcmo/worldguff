#!/bin/bash
set -e

PROJECT_DIR="/Users/carl/code/worldguff"

cd "$PROJECT_DIR"

echo ""
echo "Switching to staging..."

git checkout staging

CURRENT_BRANCH=$(git branch --show-current)

if [ "$CURRENT_BRANCH" != "staging" ]; then
  echo "Error: Not on staging branch"
  exit 1
fi

git pull --no-edit origin staging

echo ""
echo "Current branch:"
git branch --show-current

git add -A

if git diff --cached --quiet; then
  echo ""
  echo "No changes to commit."
  exit 0
fi

echo ""
read -p "Staging commit message: " MSG
if [ -z "$MSG" ]; then
  echo "No message. Aborting."
  exit 1
fi

git commit -m "$MSG"

echo ""
echo "Pushing to STAGING..."
git push origin staging

echo ""
echo "✅ Done."
echo "Now check your staging site before promoting to main."