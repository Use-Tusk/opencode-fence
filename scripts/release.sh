#!/bin/bash
# Cut a new release of @fencesandbox/opencode-fence.
#
# Usage:
#   ./scripts/release.sh [patch|minor|major] [--skip-checks]
#
#   patch          bug fixes              (0.1.0 -> 0.1.1)  (default)
#   minor          new features           (0.1.0 -> 0.2.0)
#   major          breaking changes       (0.1.0 -> 1.0.0)
#   --skip-checks  skip local lint/typecheck/test/build before bumping
#                  (CI runs them anyway; useful when iterating on the
#                  release script itself or recovering from a failed run)
#
# What this does:
#   1. Sanity checks: on main, working tree clean, commits since last tag
#   2. (unless --skip-checks) npm run lint && typecheck && test && build
#   3. Compute next version, ask for confirmation
#   4. npm version <type>            (bump + commit + tag)
#   5. git push origin main + tag
#   6. gh release create              (triggers .github/workflows/publish.yml)
#
# The publish workflow runs npm publish from a fresh checkout. Don't run
# `npm publish` locally.

set -e

VERSION_TYPE="patch"
SKIP_CHECKS=0

for arg in "$@"; do
  case "$arg" in
    patch|minor|major)
      VERSION_TYPE="$arg"
      ;;
    --skip-checks)
      SKIP_CHECKS=1
      ;;
    -h|--help)
      sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo "Usage: ./scripts/release.sh [patch|minor|major] [--skip-checks]" >&2
      exit 1
      ;;
  esac
done

# Ensure we're on main branch
CURRENT_BRANCH=$(git branch --show-current)
if [[ "$CURRENT_BRANCH" != "main" ]]; then
  echo "Error: Must be on main branch to release (currently on $CURRENT_BRANCH)" >&2
  exit 1
fi

# Check for uncommitted tracked changes
if ! git diff --quiet || ! git diff --staged --quiet; then
  echo "Error: Tracked files have uncommitted changes. Commit or stash changes first." >&2
  exit 1
fi

# Check for untracked files (warning only)
UNTRACKED=$(git ls-files --others --exclude-standard)
if [[ -n "$UNTRACKED" ]]; then
  echo "Warning: Untracked files present (continuing anyway):"
  echo "$UNTRACKED" | sed -n '1,5p'
fi

# Pull latest changes
echo "Pulling latest changes..."
git pull origin main

# Check if there are commits since last tag (previous release)
LAST_TAG=$(git describe --tags --abbrev=0 2>/dev/null || echo "")
if [[ -n "$LAST_TAG" ]]; then
  COMMITS_SINCE_TAG=$(git rev-list "$LAST_TAG"..HEAD --count)
  if [[ "$COMMITS_SINCE_TAG" -eq 0 ]]; then
    echo "Error: No commits since last tag ($LAST_TAG). Nothing to release." >&2
    exit 1
  fi
  echo "Commits since $LAST_TAG: $COMMITS_SINCE_TAG"
else
  echo "No previous tags found; this appears to be the first release."
fi

# Calculate the next version without tagging/committing yet
CURRENT_VERSION=$(node -p "require('./package.json').version")
IFS='.' read -r MAJOR MINOR PATCH <<< "$CURRENT_VERSION"
if [[ -z "$MAJOR" || -z "$MINOR" || -z "$PATCH" ]]; then
  echo "Error: Failed to parse current version: $CURRENT_VERSION" >&2
  exit 1
fi

case "$VERSION_TYPE" in
  patch)
    PATCH=$((PATCH + 1))
    ;;
  minor)
    MINOR=$((MINOR + 1))
    PATCH=0
    ;;
  major)
    MAJOR=$((MAJOR + 1))
    MINOR=0
    PATCH=0
    ;;
esac

NEW_VERSION="${MAJOR}.${MINOR}.${PATCH}"
NEW_TAG="v$NEW_VERSION"

# Check if tag already exists
if git rev-parse "$NEW_TAG" &>/dev/null; then
  echo "Error: Tag $NEW_TAG already exists!" >&2
  exit 1
fi

# Local CI gates: run the same checks the publish workflow will run, before
# we bump anything irreversible. The publish workflow re-runs them too, but
# catching failures here saves the "abandon the release" recovery dance.
if [[ "$SKIP_CHECKS" -eq 0 ]]; then
  echo ""
  echo "Running local CI gates (lint, typecheck, test, build)..."
  echo "Use --skip-checks to skip; CI will run them again regardless."
  npm run lint
  npm run typecheck
  npm test
  npm run build
fi

echo ""
echo "Ready to release: $NEW_VERSION"
echo "This will:"
echo "  1. Bump version ($CURRENT_VERSION -> $NEW_VERSION)"
echo "  2. Commit the version bump and create tag $NEW_TAG"
echo "  3. Push commit and tag to origin"
echo "  4. Create a GitHub release (triggers publish workflow)"
echo ""
read -p "Proceed? [y/N] " -n 1 -r
echo ""

if [[ ! $REPLY =~ ^[Yy]$ ]]; then
  echo "Aborted."
  exit 0
fi

# Bump version (this updates package.json, package-lock.json, commits, and tags)
echo "Bumping $VERSION_TYPE version..."
npm version "$VERSION_TYPE" -m "bump to v%s"

# Push commit and tag
echo "Pushing to origin..."
git push origin main
git push origin "$NEW_TAG"

# Create GitHub release (triggers publish.yml workflow)
echo "Creating GitHub release..."
gh release create "$NEW_TAG" --generate-notes

echo ""
echo "Release $NEW_TAG created successfully."
echo "  Actions:  https://github.com/fencesandbox/opencode-fence/actions"
echo "  Release:  https://github.com/fencesandbox/opencode-fence/releases/tag/$NEW_TAG"
echo "  npm (after publish): https://www.npmjs.com/package/@fencesandbox/opencode-fence/v/$NEW_VERSION"
