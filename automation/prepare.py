"""Combine upstream Wrangler configuration with this fork's production identity."""

import copy
import hashlib
import json
import re
import subprocess
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def schema_contract(root):
    tables = []
    source = (root / "mail-worker/src/init/init.js").read_text(encoding="utf-8")
    fingerprint = {"init": source}
    for path in sorted((root / "mail-worker/src/entity").glob("*.js")):
        code = path.read_text(encoding="utf-8")
        fingerprint[path.name] = code
        if "sqliteTable(" not in code:
            continue
        table = re.search(r"sqliteTable\(\s*['\"](\w+)['\"]", code)
        columns = re.findall(r"\b(?:text|integer|real|blob|numeric)\(\s*['\"](\w+)['\"]", code)
        if not table or not columns:
            raise ValueError(f"Unsupported schema declaration: {path.name}; review before deploying")
        tables.append({"name": table[1], "columns": sorted(set(columns))})
    if not tables:
        raise ValueError("No database schema found")
    indexes = sorted(set(re.findall(r"CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+(\w+)", source, re.I)))
    if not indexes:
        raise ValueError("No database index contract found")
    return {"tables": tables, "indexes": indexes}, fingerprint


def build_config(original, production, root, build):
    config = copy.deepcopy(original)
    if config.get("name") != production["name"]:
        raise ValueError("Upstream Worker name changed; review the production configuration")
    ws = [b for b in config.get("durable_objects", {}).get("bindings", []) if b.get("name") == "ws"]
    if len(ws) != 1 or ws[0].get("class_name") != "MailHub":
        raise ValueError("Upstream realtime binding changed; review the upgrade coordinator")
    if set(config.get("vars", {})) & {"admin", "domain", "jwt_secret"}:
        raise ValueError("Upstream now sets production runtime variables; review before deploying")

    worker = root / "mail-worker"
    config.update({
        "main": (root / "automation/worker-entry.mjs").as_posix(),
        "keep_vars": True,
        "workers_dev": False,
        "preview_urls": False,
        "routes": [{"pattern": production["domain"], "custom_domain": True}],
    })
    for field, key in [("d1_databases", "d1"), ("kv_namespaces", "kv")]:
        overrides = production[key]
        bindings = config.setdefault(field, [])
        match = next((b for b in bindings if b.get("binding") == overrides["binding"]), None)
        if match is None:
            bindings.append(copy.deepcopy(overrides))
        else:
            match.update(overrides)

    assets = config["assets"]
    assets["directory"] = (worker / assets["directory"]).resolve().as_posix()
    paths = assets.get("run_worker_first", [])
    if paths is not True:
        paths = list(paths) if isinstance(paths, list) else []
        if "/api/*" not in paths:
            paths.append("/api/*")
        assets["run_worker_first"] = paths
    config.setdefault("define", {})["__CLOUD_MAIL_BUILD__"] = json.dumps(build, ensure_ascii=True, separators=(",", ":"))
    config["build"] = {
        "cwd": worker.as_posix(),
        "command": "pnpm --prefix ../mail-vue install --frozen-lockfile && pnpm --prefix ../mail-vue run build",
    }
    return config


def prepare(root=ROOT):
    production = json.loads((root / "automation/production.json").read_text(encoding="utf-8"))
    original = tomllib.loads((root / "mail-worker/wrangler.toml").read_text(encoding="utf-8"))
    contract, source = schema_contract(root)
    migration = hashlib.sha256(json.dumps({"source": source, "schema": contract, "d1": production["d1"], "kv": production["kv"]}, sort_keys=True).encode()).hexdigest()
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("Cannot identify the production Git commit")
    vue = (root / "mail-vue/src/views/sys-setting/index.vue").read_text(encoding="utf-8")
    version = re.search(r"const\s+currentVersion\s*=\s*['\"](v[\d.]+)['\"]", vue)
    if not version:
        raise ValueError("Cannot identify the upstream application version")
    build = {
        "commit": commit,
        "version": version[1],
        "upstream": json.loads((root / "automation/upstream.json").read_text(encoding="utf-8"))["commit"],
        "migration": migration,
        "schema": contract,
    }
    config = build_config(original, production, root, build)
    output = root / "mail-worker/.wrangler/automation"
    output.mkdir(parents=True, exist_ok=True)
    (output / "wrangler.json").write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    print(f"Prepared {version[1]} from {commit}; schema {migration[:12]}; existing db/kv/domain retained")
    return config


if __name__ == "__main__":
    prepare()
