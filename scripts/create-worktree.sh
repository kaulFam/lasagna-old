#!/bin/bash

# create-worktree.sh - Create a git worktree for an issue
#
# Usage: create-worktree.sh --issue-key <STA-XXX> --project-key <project-key> --worktree <path>
#        create-worktree.sh --check
#
# --check makes nothing: it exits non-zero, with the reason, when no worktree
# could be made in this repo. idow runs it before creating a new issue, so a
# repo that cannot take a space leaves no issue behind.
#
# Creates a git worktree at --worktree, the path idow got from
# `lasagna --internal-state worktree-path`, from the repository root.
#
# Post-creation setup (file copying, env overrides, dependency installation)
# is handled by `post_workspace_init` commands in .pappardelle.yml, executed by idow.
#
# Outputs: JSON with worktree_path and issue_key
# Exit code: 0 on success, 1 on failure

set -e

# Configuration (overridable via env vars for testing)
MAIN_REPO="${MAIN_REPO:-${LASAGNA_MAIN_REPO_ROOT:-${LASAGNA_PROJECT_ROOT:-$(git rev-parse --show-toplevel)}}}"

# Parse arguments
ISSUE_KEY=""
PROJECT_KEY=""
WORKTREE_PATH=""
CHECK_ONLY=false

while [[ $# -gt 0 ]]; do
    case $1 in
        --issue-key)
            ISSUE_KEY="$2"
            shift 2
            ;;
        --project-key)
            PROJECT_KEY="$2"
            shift 2
            ;;
        --worktree)
            WORKTREE_PATH="$2"
            shift 2
            ;;
        --check)
            CHECK_ONLY=true
            shift
            ;;
        --help|-h)
            echo "Usage: create-worktree.sh --issue-key <STA-XXX> --project-key <project-key> --worktree <path>"
            echo ""
            echo "Creates a git worktree at <path>"
            exit 0
            ;;
        *)
            echo "Error: Unknown option: $1" >&2
            exit 1
            ;;
    esac
done

# --check needs none of these; it is answered below, once the helpers are
# defined.
if [[ "$CHECK_ONLY" != true ]]; then
    if [[ -z "$ISSUE_KEY" ]]; then
        echo "Error: --issue-key is required" >&2
        exit 1
    fi

    if [[ -z "$PROJECT_KEY" ]]; then
        echo "Error: --project-key is required" >&2
        exit 1
    fi

    if [[ -z "$WORKTREE_PATH" ]]; then
        echo "Error: --worktree is required" >&2
        exit 1
    fi

    # Create parent directory if needed
    mkdir -p "$(dirname "$WORKTREE_PATH")"
fi

log() {
    echo "[create-worktree] $*" >&2
}

# Remove stale .git/index.lock left behind by crashed git processes.
# Must run before any git operations (stash, fetch, checkout, pull).
# Uses git rev-parse to resolve the correct .git directory, which works
# both in normal repos (.git is a directory) and worktrees (.git is a file).
remove_stale_index_lock() {
    local git_common_dir
    git_common_dir=$(git -C "$MAIN_REPO" rev-parse --git-common-dir 2>/dev/null) || return
    local lock_file="$git_common_dir/index.lock"
    if [[ -f "$lock_file" ]]; then
        # Only skip removal if a git process is actively holding the lock.
        # Plain `lsof FILE` matches ANY process (including macOS Spotlight/mds),
        # causing false positives. Filter to git commands only.
        if command -v lsof >/dev/null 2>&1 && lsof "$lock_file" 2>/dev/null | awk 'NR>1{print $1}' | grep -qi '^git'; then
            log "WARNING: index.lock is held by a running git process, skipping removal"
            return
        fi
        log "Removing stale index.lock at $lock_file..."
        rm -f "$lock_file"
    fi
}

# git-crypt reads its key from the git dir of the checkout it runs in, and a
# linked worktree has a git dir of its own (.git/worktrees/<name>). A plain
# `git worktree add` in an unlocked repo therefore fails on its first secret
# file. The key of an unlocked main checkout lives here.
git_crypt_key_dir() {
    local common_dir
    common_dir=$(git -C "$MAIN_REPO" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 1
    printf '%s/git-crypt\n' "$common_dir"
}

# True when the repo encrypts files with git-crypt: some .gitattributes in
# HEAD names its filter.
uses_git_crypt() {
    git -C "$MAIN_REPO" grep -q 'filter=git-crypt' HEAD -- ':(glob)**/.gitattributes' 2>/dev/null
}

# A repo whose secrets need git-crypt but whose main checkout holds no key
# would fail part-way through `git worktree add`. Say so before anything is
# made.
check_git_crypt_unlocked() {
    local key_dir
    key_dir=$(git_crypt_key_dir) || return 0
    if uses_git_crypt && [[ ! -d "$key_dir" ]]; then
        echo "Error: $(basename "$MAIN_REPO") uses git-crypt and its main checkout is locked; run git-crypt unlock there" >&2
        return 1
    fi
}

# `git worktree add` with its arguments. In a repo unlocked with git-crypt the
# worktree is made with nothing checked out, given a copy of the key, and only
# then checked out, so its secret files are decrypted.
add_worktree() {
    local key_dir
    key_dir=$(git_crypt_key_dir) || key_dir=""
    if [[ -n "$key_dir" && -d "$key_dir" ]]; then
        git worktree add --no-checkout "$@"
        local worktree_git_dir
        worktree_git_dir=$(git -C "$WORKTREE_PATH" rev-parse --path-format=absolute --git-dir)
        rm -rf "$worktree_git_dir/git-crypt"
        cp -R "$key_dir" "$worktree_git_dir/git-crypt"
        git -C "$WORKTREE_PATH" reset --hard --quiet HEAD
    else
        git worktree add "$@"
    fi
}

# What a new worktree needs of the repo, checked without making anything.
if [[ "$CHECK_ONLY" == true ]]; then
    if ! git -C "$MAIN_REPO" rev-parse --git-dir >/dev/null 2>&1; then
        echo "Error: $MAIN_REPO is not a git checkout" >&2
        exit 1
    fi
    check_git_crypt_unlocked
    exit 0
fi

# Create worktree if it doesn't exist
if [[ ! -d "$WORKTREE_PATH" ]]; then
    log "Creating worktree at $WORKTREE_PATH"
    check_git_crypt_unlocked
    cd "$MAIN_REPO"

    # Clean up any stale index.lock before running git operations
    remove_stale_index_lock

    # Create worktree — reuse existing branch or create a new one
    if git show-ref --verify --quiet "refs/heads/$ISSUE_KEY"; then
        log "Branch $ISSUE_KEY already exists, reusing it"
        add_worktree "$WORKTREE_PATH" "$ISSUE_KEY" >&2 2>&1
    else
        # Detect default branch (main or master)
        DEFAULT_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null || true)
        DEFAULT_BRANCH="${DEFAULT_BRANCH#refs/remotes/origin/}"
        if [[ -z "$DEFAULT_BRANCH" ]]; then
            # Fallback: check which branch exists on remote
            if git show-ref --verify --quiet refs/remotes/origin/main 2>/dev/null; then
                DEFAULT_BRANCH="main"
            else
                DEFAULT_BRANCH="master"
            fi
        fi

        # Fetch latest default branch so the new worktree branches from up-to-date
        # origin/<default>. We deliberately do NOT checkout, pull, or stash the
        # main repo here — `git worktree add ... origin/<default>` works regardless
        # of what's checked out, and silently mutating the main repo can revert
        # merged commits when a stale auto-stash later pops over a newer master.
        log "Fetching latest $DEFAULT_BRANCH..."
        git fetch --no-recurse-submodules origin "$DEFAULT_BRANCH" --quiet >&2 2>&1

        log "Preparing worktree (new branch '$ISSUE_KEY')"
        add_worktree "$WORKTREE_PATH" -b "$ISSUE_KEY" "refs/remotes/origin/$DEFAULT_BRANCH" >&2 2>&1
    fi
    log "Worktree created with branch $ISSUE_KEY"
else
    log "Worktree already exists at $WORKTREE_PATH"
fi

# Output JSON
echo "{\"worktree_path\":\"$WORKTREE_PATH\",\"issue_key\":\"$ISSUE_KEY\"}"
