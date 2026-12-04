"""List, export and remove the OAuth records in the worker's KV namespace that predate a cutoff.

Run by an operator from this repository, with their own Cloudflare login (it shells out to
`npx wrangler`). Nothing is deleted unless `--delete`, `--before` and `--confirm` are all given.

  report (default):  counts per prefix, and an export of every grant's and client's metadata
                     (ids, client name, redirect URIs, scope, timestamps; never the encrypted
                     props or secret hashes) to --out, a directory outside any repository.
  --delete:          deletes every `client:` and `grant:` record created before --before (unix
                     seconds), and every `token:` record that belongs to a deleted grant, whatever
                     its own date (a refreshed token can be newer than its grant). Records with no
                     date field count as older than the cutoff. `transaction:` records expire on
                     their own and are left alone.

A record that cannot be read stops the run: nothing is deleted on a failed or partial read.
Durable Object storage (each MCP session's stored props) is not touched here; it is removed by a
later deploy that deletes the old Durable Object class.
"""
import argparse, json, os, subprocess, sys, tempfile, time

PREFIXES = ("client:", "grant:", "token:")
MAX_AGE_DAYS = 30


class ReadError(RuntimeError):
    pass


def wrangler(namespace_id, *args, capture=True):
    cmd = ["npx", "--no-install", "wrangler", "kv", *args, "--namespace-id", namespace_id, "--remote"]
    return subprocess.run(cmd, check=True, capture_output=capture, text=True).stdout


def list_keys(namespace_id, prefix):
    return [k["name"] for k in json.loads(wrangler(namespace_id, "key", "list", "--prefix", prefix))]


def get_record(namespace_id, key):
    try:
        raw = wrangler(namespace_id, "key", "get", key)
    except subprocess.CalledProcessError as exc:
        raise ReadError(f"could not read {key}: exit {exc.returncode}") from None
    try:
        record = json.loads(raw)
    except json.JSONDecodeError:
        raise ReadError(f"could not parse {key}") from None
    if not isinstance(record, dict):
        raise ReadError(f"unexpected record shape for {key}")
    return record


def created(prefix, record):
    value = record.get("registrationDate") if prefix == "client:" else record.get("createdAt")
    return value if isinstance(value, (int, float)) else None


def grant_ref(key):
    """`grant:<userId>:<grantId>` -> `<userId>:<grantId>`."""
    return key[len("grant:"):]


def token_grant_ref(key):
    """`token:<userId>:<grantId>:<tokenId>` -> `<userId>:<grantId>`."""
    parts = key[len("token:"):].split(":")
    return ":".join(parts[:2]) if len(parts) >= 3 else None


def check_before(before):
    now = int(time.time())
    if before > now:
        sys.exit(f"--before {before} is in the future (now {now}); it must be unix seconds")
    if before < now - MAX_AGE_DAYS * 86400:
        sys.exit(f"--before {before} is more than {MAX_AGE_DAYS} days old; check the value (unix seconds)")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--namespace-id", required=True, help="the OAUTH_KV namespace id from wrangler.jsonc")
    ap.add_argument("--out", required=True, help="directory outside any repository for the export")
    ap.add_argument("--delete", action="store_true")
    ap.add_argument("--before", type=int, help="unix seconds; the cutoff for --delete")
    ap.add_argument("--confirm", action="store_true", help="required with --delete")
    a = ap.parse_args()
    if a.delete:
        if not (a.before and a.confirm):
            sys.exit("--delete needs --before <unix seconds> and --confirm")
        check_before(a.before)
    os.makedirs(a.out, exist_ok=True)

    rows = {}
    try:
        for prefix in PREFIXES:
            rows[prefix] = []
            for key in list_keys(a.namespace_id, prefix):
                rec = get_record(a.namespace_id, key) if prefix != "token:" else None
                row = {"key": key, "created": created(prefix, rec) if rec is not None else None}
                if prefix == "client:":
                    row.update(clientName=rec.get("clientName"), redirectUris=rec.get("redirectUris"),
                               tokenEndpointAuthMethod=rec.get("tokenEndpointAuthMethod"))
                elif prefix == "grant:":
                    row.update(clientId=rec.get("clientId"), userId=rec.get("userId"), scope=rec.get("scope"))
                rows[prefix].append(row)
    except ReadError as exc:
        sys.exit(f"stopped, nothing deleted: {exc}")

    for prefix, items in rows.items():
        with open(os.path.join(a.out, f"{prefix.rstrip(':')}s.jsonl"), "w") as f:
            for r in items:
                f.write(json.dumps(r) + "\n")
        undated = sum(1 for r in items if r["created"] is None) if prefix != "token:" else "-"
        print(f"{prefix:8} total={len(items)} undated={undated}")
    if not a.delete:
        print(f"report only; export written to {a.out}")
        return

    old = lambda r: r["created"] is None or r["created"] < a.before
    doomed_clients = [r["key"] for r in rows["client:"] if old(r)]
    doomed_grants = [r["key"] for r in rows["grant:"] if old(r)]
    doomed_refs = {grant_ref(k) for k in doomed_grants}
    doomed_tokens = [r["key"] for r in rows["token:"] if token_grant_ref(r["key"]) in doomed_refs]
    doomed = doomed_clients + doomed_grants + doomed_tokens
    print(f"deleting clients={len(doomed_clients)} grants={len(doomed_grants)} tokens={len(doomed_tokens)} "
          f"(cutoff {a.before})")
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(doomed, f)
        path = f.name
    try:
        wrangler(a.namespace_id, "bulk", "delete", path, "--force", capture=False)
    finally:
        os.unlink(path)
    print("left after deletion:", {p: len(list_keys(a.namespace_id, p)) for p in PREFIXES})


if __name__ == "__main__":
    main()
