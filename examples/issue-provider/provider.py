#!/usr/bin/env python3
"""A local JSON issue source demonstrating Nitra's provider protocol.

Only Python's standard library is needed. The configured source is read for each
request, so edits are reflected by synchronization without restarting Nitra.
"""

import base64
import json
import os
import sys


ROOT = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as manifest_file:
    MANIFEST = json.load(manifest_file)


def source(params):
    config = params.get("connection", {}).get("config", {})
    path = config.get("path", "")
    if not os.path.isabs(path):
        raise ValueError("Configure an absolute JSON source path")
    with open(path, encoding="utf-8") as source_file:
        result = json.load(source_file)
    if not isinstance(result.get("issues"), list):
        raise ValueError("Source requires an issues array")
    return config, result


def issue_key(item):
    return (item["updated_at"], item["external_id"])


def normalize(item):
    result = dict(item)
    result.setdefault("identifier", result["external_id"])
    result.setdefault("description", "")
    result.setdefault("url", "")
    result.setdefault("status", "open")
    result.setdefault("remote_status", result["status"])
    result.setdefault("created_at", result["updated_at"])
    result.setdefault("assignees", [])
    result.setdefault("labels", [])
    result.setdefault("metadata", {})
    result["available"] = True
    return result


def handle(method, params):
    if method == "initialize":
        if params.get("protocol_version") != 1:
            raise ValueError("Unsupported protocol version")
        return {
            "id": MANIFEST["id"],
            "name": MANIFEST["name"],
            "version": MANIFEST["version"],
            "protocol_version": 1,
            "capabilities": MANIFEST["capabilities"],
            "configuration": MANIFEST["configuration"],
        }
    config, data = source(params)
    if method == "connection.validate":
        return {
            "account": {"id": "local-file", "name": "Local JSON source"},
            "capabilities": MANIFEST["capabilities"],
        }
    if method == "scope.list":
        return {"scopes": data.get("scopes", [{"external_id": "all", "name": "All issues", "kind": "file", "enabled": True}])}
    if method == "issue.sync":
        request = params["request"]
        since = request.get("since", "")
        scope = request["scope"]["external_id"]
        items = sorted((normalize(item) for item in data["issues"]), key=issue_key)
        items = [item for item in items if item["updated_at"] >= since and (scope == "all" or scope in item["metadata"].get("scopes", []))]
        cursor = request.get("cursor", "")
        if cursor:
            last_key = tuple(json.loads(base64.urlsafe_b64decode(cursor)))
            items = [item for item in items if issue_key(item) > last_key]
        page_size = min(100, max(1, int(config.get("page_size", 50))))
        page = items[:page_size]
        next_cursor = ""
        if len(items) > page_size:
            next_cursor = base64.urlsafe_b64encode(json.dumps(issue_key(page[-1])).encode()).decode()
        return {"issues": page, "next_cursor": next_cursor}
    if method == "issue.get":
        for item in data["issues"]:
            if item["external_id"] == params["external_id"]:
                return normalize(item)
        raise ValueError("Issue no longer exists in the JSON source")
    if method == "issue.comments":
        return {"comments": data.get("comments", {}).get(params["external_id"], [])}
    raise ValueError("Unsupported provider method")


for line in sys.stdin:
    request = None
    try:
        if len(line) > 4 * 1024 * 1024:
            raise ValueError("Request exceeds protocol limit")
        request = json.loads(line)
        if request.get("jsonrpc") != "2.0":
            raise ValueError("Expected JSON-RPC 2.0")
        if "id" not in request:
            continue
        response = {"jsonrpc": "2.0", "id": request["id"], "result": handle(request["method"], request.get("params", {}))}
    except Exception:
        # Never echo params, credentials or source contents in errors or stderr.
        response = {"jsonrpc": "2.0", "id": request.get("id") if isinstance(request, dict) else None, "error": {"code": -32000, "message": "Provider request failed; check the configured JSON source and request"}}
    print(json.dumps(response, ensure_ascii=False), flush=True)
