"""Prepare a normal upstream merge; the workflow tests it before pushing main."""

import argparse
import json
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROTECTED = [".github/workflows", "automation", "DEPLOYMENT.md", "docs/superpowers"]

# Reviewed v3.7 cleanup: two non-unique search indexes and the predecessor
# of idx_user_email_unique_nocase. Never exempt DROP INDEX as a category.
REVIEWED_INDEX_DROPS = {
    "db.prepare('DROP INDEX IF EXISTS idx_email_name_nocase'),",
    "db.prepare('DROP INDEX IF EXISTS idx_email_subject_nocase'),",
    "c.env.db.prepare('DROP INDEX IF EXISTS idx_user_email_nocase'),",
}


def git(root, *args, check=True):
    result = subprocess.run(["git", *args], cwd=root, text=True, encoding="utf-8", capture_output=True)
    if check and result.returncode:
        raise RuntimeError(result.stderr.strip() or f"git {args[0]} failed")
    return result


def reject_destructive_migrations(diff):
    initializer = False
    for line in diff.splitlines():
        if line.startswith("diff --git "):
            initializer = line == "diff --git a/mail-worker/src/init/init.js b/mail-worker/src/init/init.js"
        if not line.startswith("+") or line.startswith("+++ "):
            continue
        statement = line[1:].strip()
        if initializer and statement in REVIEWED_INDEX_DROPS:
            continue
        if re.search(r"\b(?:DROP|DELETE|TRUNCATE)\b", statement, re.I):
            raise RuntimeError("New destructive database migration detected; review it manually before updating production")


def prepare_merge(root=ROOT, ref="refs/remotes/upstream/main", verify_chain=False):
    if git(root, "status", "--porcelain", "--untracked-files=no").stdout.strip():
        raise RuntimeError("Tracked worktree changes must be committed before synchronizing upstream")
    before = git(root, "rev-parse", "HEAD").stdout.strip()
    target = git(root, "rev-parse", ref).stdout.strip()
    ancestor = git(root, "merge-base", "--is-ancestor", target, "HEAD", check=False)
    if ancestor.returncode not in (0, 1):
        raise RuntimeError("Cannot compare upstream history")
    if ancestor.returncode == 0:
        if verify_chain:
            git(root, "commit", "--allow-empty", "-m", "Verify automatic update and production checks")
        return {"changed": verify_chain, "commit": git(root, "rev-parse", "HEAD").stdout.strip(), "upstream": target, "previous": before}

    diff = git(root, "diff", "--unified=0", f"HEAD...{target}", "--", "mail-worker/src/init", ":(glob)mail-worker/**/*.sql").stdout
    reject_destructive_migrations(diff)
    merged = git(root, "merge", "--no-commit", "--no-ff", target, check=False)
    try:
        if merged.returncode not in (0, 1):
            raise RuntimeError(merged.stderr.strip() or "Upstream merge failed")
        known = set(git(root, "ls-files").stdout.splitlines()) | set(git(root, "ls-tree", "-r", "--name-only", "HEAD").stdout.splitlines())
        for path in PROTECTED:
            if any(name == path or name.startswith(path + "/") for name in known):
                git(root, "restore", "--source=HEAD", "--staged", "--worktree", "--", path)
        conflicts = git(root, "diff", "--name-only", "--diff-filter=U").stdout.strip()
        if conflicts:
            raise RuntimeError(f"Application merge conflicts require review: {conflicts}")
        if merged.returncode and not git(root, "rev-parse", "-q", "--verify", "MERGE_HEAD", check=False).stdout.strip():
            raise RuntimeError(merged.stderr.strip() or "Upstream merge did not start")
        state = {"repository": "maillab/cloud-mail", "branch": "main", "commit": target}
        (root / "automation/upstream.json").write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
        git(root, "add", "--", "automation/upstream.json")
        git(root, "commit", "-m", f"Sync cloud-mail upstream {target[:12]}")
    except Exception:
        git(root, "merge", "--abort", check=False)
        raise
    return {"changed": True, "commit": git(root, "rev-parse", "HEAD").stdout.strip(), "upstream": target, "previous": before}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify-chain", action="store_true", help="Create one explicit validation commit when upstream is already current")
    args = parser.parse_args()
    result = prepare_merge(verify_chain=args.verify_chain)
    print(json.dumps(result))
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as stream:
            for name, value in result.items():
                stream.write(f"{name}={str(value).lower() if isinstance(value, bool) else value}\n")
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as stream:
            stream.write(f"Upstream `{result['upstream']}`; candidate `{result['commit']}`. " + ("Build checks must pass before main is pushed.\n" if result["changed"] else "No upstream changes; no deployment was started.\n"))


if __name__ == "__main__":
    main()
