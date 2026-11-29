#!/bin/bash

# Test: Lasagna's own python helpers run outside the repo
#
# idow works in the repo, where python3 may be a mise shim that refuses to run
# while the repo's mise config is untrusted. create_issue converts the Jira
# description to ADF with python3, so it has to run that from its own
# directory. Here python3 is a shim that fails whenever it is started inside
# the repo, as an untrusted mise config makes it.
#
# Usage: ./test-tracker-helper-cwd.sh

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PASS=0
FAIL=0

RED='\033[0;31m'
GREEN='\033[0;32m'
BOLD='\033[1m'
RESET='\033[0m'

# The interpreter itself, not a version manager's shim: a shim would find the
# fake python3 below on PATH and run it again.
REAL_PYTHON3="$(python3 -c 'import sys; print(sys.executable)')"
TMP_ROOT="$(mktemp -d)"
# Resolved, so the shim's prefix match is not fooled by /tmp -> /private/tmp.
TMP_ROOT="$(cd "$TMP_ROOT" && pwd -P)"
# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() { rm -rf "$TMP_ROOT"; }
trap cleanup EXIT

assert_eq() {
    local test_name="$1" expected="$2" actual="$3"
    if [[ "$actual" == "$expected" ]]; then
        echo -e "  ${GREEN}PASS${RESET} $test_name"
        PASS=$((PASS + 1))
    else
        echo -e "  ${RED}FAIL${RESET} $test_name"
        echo "    Expected: \"$expected\""
        echo "    Actual:   \"$actual\""
        FAIL=$((FAIL + 1))
    fi
}

REPO="$TMP_ROOT/repo"
BIN="$TMP_ROOT/bin"
mkdir -p "$REPO" "$BIN"
cat > "$REPO/.pappardelle.yml" <<'YAML'
version: 1
team_prefix: TST
issue_tracker:
  provider: jira
  base_url: https://acme.atlassian.net
YAML

cat > "$BIN/python3" <<SH
#!/bin/bash
case "\$(pwd -P)/" in
    "$REPO"/*)
        echo "mise ERROR Config files in $REPO/.mise.toml are not trusted." >&2
        exit 1 ;;
esac
exec "$REAL_PYTHON3" "\$@"
SH
cat > "$BIN/acli" <<SH
#!/bin/bash
printf '%s\n' "\$@" > "$TMP_ROOT/acli-args"
echo "✓ Work item TST-42 has been created"
SH
chmod +x "$BIN/python3" "$BIN/acli"

echo -e "${BOLD}Test: create_issue converts the description outside the repo${RESET}"
set +e
OUTPUT=$(
    cd "$REPO" &&
        PATH="$BIN:$PATH" bash -c '
            source "$1/provider-helpers.sh"
            create_issue --title "Faster login" --prompt "speed up login" \
                --config "$2/.pappardelle.yml"
        ' _ "$SCRIPT_DIR" "$REPO" 2>&1
)
STATUS=$?
set -e
assert_eq "create_issue succeeds" "0" "$STATUS"
assert_eq "it prints the new issue" \
    '{"issue_key":"TST-42","issue_url":"https://acme.atlassian.net/browse/TST-42"}' \
    "$(tail -1 <<< "$OUTPUT")"
assert_eq "acli got a description file" "1" \
    "$(grep -c -- '--description-file' "$TMP_ROOT/acli-args" 2>/dev/null || echo 0)"

echo ""
if [[ "$FAIL" -eq 0 ]]; then
    echo -e "${GREEN}${BOLD}All $PASS tests passed${RESET}"
else
    echo -e "${RED}${BOLD}$FAIL of $((PASS + FAIL)) tests failed${RESET}"
    exit 1
fi
