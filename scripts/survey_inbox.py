"""PodHop operator inbox and quiet Tandem FYIs. Run from the existing poll."""
import json
import os
from pathlib import Path
import sys
import subprocess
import time
import urllib.error
import urllib.request


REPO = "metavirus/mtg-events-chatgpt"
WORKFLOWS = {".github/workflows/daily-discord-survey.yml": "Discord",
             ".github/workflows/daily-surveyor.yml": "Wizards"}
# Last inspected runs at rollout. The Wizards batch was already recovered.
BASE = {"Discord": [49216544942, 1], "Wizards": [49212983760, 1]}
INTERRUPTED = {"cancelled", "timed_out"}


def record(state, name, key, problem):
    active = state.setdefault("open", {})
    if bool(problem) == (name in active):
        return
    if problem:
        incident = f"podhop-survey-{name.lower()}-{key}"
        active[name] = incident
    else:
        incident = active.pop(name)
    mid = incident if problem else incident + "-clear"
    text = f"PodHop {name}: {problem or 'subsequent check passed'}. Case {incident}."
    if name in BASE:
        text += f" https://github.com/{REPO}/actions/runs/{key.split('-')[0]}"
    state.setdefault("inbox", {})[mid] = {"message_id": mid, "body": text}


def publication_confirmed(run_id, attempt):
    """Read only the publication outcome for this GitHub attempt."""
    database = os.environ.get("SUPABASE_DB_URL")
    if not database:
        return False
    try:
        result = subprocess.run(
            ["psql", "-XAt", database, "-v", "ON_ERROR_STOP=1", "-c",
             f"select public.podhop_wizards_publication({int(run_id)}, {int(attempt)})"],
            capture_output=True, text=True, timeout=12, check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return result.stdout.strip() == "t"


def reconcile(state, runs, has_publication=publication_confirmed):
    last = state.setdefault("last", BASE.copy())
    for run in sorted(runs, key=lambda x: x["id"]):
        name = WORKFLOWS.get(run["path"])
        if not name or run["event"] != "schedule" or run["status"] != "completed":
            continue
        stamp = [int(run["id"]), int(run["run_attempt"])]
        result = run["conclusion"]
        if stamp <= last[name]:
            # A failed run can acquire its publication receipt after the
            # first poll. Recheck the active incident without replaying it.
            pending = state.get("open", {}).get(name)
            identity = f"podhop-survey-wizards-{stamp[0]}-{stamp[1]}"
            if name == "Wizards" and result in INTERRUPTED and pending == identity and has_publication(*stamp):
                state.setdefault("reconciled", {})[name] = stamp
                record(state, name, "%s-%s" % tuple(stamp), "")
            continue
        if not result or not result.replace("_", "").isascii() or not result.replace("_", "").isalpha():
            raise ValueError("missing or invalid conclusion")
        last[name] = stamp
        if name == "Wizards" and result in INTERRUPTED and has_publication(*stamp):
            state.setdefault("reconciled", {})[name] = stamp
            # Close through the normal durable outbox so Tandem sees recovery.
            record(state, name, "%s-%s" % tuple(stamp), "")
            continue
        if name == "Wizards" and result in INTERRUPTED:
            result += " (publication could not be confirmed for this run)"
        record(state, name, "%s-%s" % tuple(stamp), "" if result == "success" else result)


def save(path, state):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def drain(path, state, send):
    save(path, state)  # Local receipt before any uncertain network outcome.
    for row in state.get("inbox", {}).values():
        if "sent" in row:
            continue
        send({"message_id": row["message_id"], "body": row["body"]})
        row["sent"] = int(time.time())
        save(path, state)


def reconcile_verified_legacy(state, receipt_path):
    """Close only the owner-verified pre-mapping incident, without replay."""
    incident = "podhop-survey-wizards-50359154315-1"
    if state.get("open", {}).get("Wizards") != incident or not receipt_path.exists():
        return
    receipts = json.loads(receipt_path.read_text(encoding="utf-8"))
    if not receipts.get(incident):
        return
    record(state, "Wizards", "50359154315-1", "")
    state["inbox"][incident + "-clear"]["body"] = (
        "PodHop Wizards: publication verified; no replay needed. Case " + incident +
        ". https://github.com/" + REPO + "/actions/runs/50359154315"
    )
    state.setdefault("reconciled", {})["Wizards"] = [50359154315, 1]


def fetch_page(url, open_url=urllib.request.urlopen, sleep=time.sleep):
    # Only retry a read. Rate-limit responses and permanent errors are not replayed.
    for delay in (1, 3, None):
        try:
            with open_url(url, timeout=10) as response:
                return json.load(response)["workflow_runs"], response.headers.get("Link", "")
        except urllib.error.HTTPError as exc:
            if delay is None or exc.code not in (500, 502, 503, 504):
                raise
        except (urllib.error.URLError, TimeoutError):
            if delay is None:
                raise
        sleep(delay)


def fetch(state):
    url = f"https://api.github.com/repos/{REPO}/actions/runs?event=schedule&per_page=10"
    runs = []
    last = state.get("last", BASE)
    while url:
        batch, links = fetch_page(url)
        if not batch:
            raise ValueError("no schedule history")
        runs.extend(batch)
        if min(row["id"] for row in batch) <= min(v[0] for v in last.values()):
            break
        url = next((p.split(">")[0].strip().lstrip("<")
                    for p in links.split(",") if 'rel="next"' in p), None)
        if url and not url.startswith("https://api.github.com/"):
            raise ValueError("unexpected pagination")
    return runs


def main(path):
    from drain_tandem_wpn_actions import send_local
    state = json.loads(path.read_text()) if path.exists() else {}
    reconcile_verified_legacy(state, path.with_name("survey-publication-receipts.json"))
    now = int(time.time())
    # Shared unauthenticated GitHub budget: 60 requests/hour. Retry outbox
    # independently of metadata polling, including after a lost confirmation.
    if now >= state.get("next_poll", 0):
        state["next_poll"] = now + 300
        try:
            reconcile(state, fetch(state))
        except Exception as exc:
            record(state, "monitor", str(now), f"schedule lookup failed ({type(exc).__name__})")
        else:
            state["checked"] = now
            record(state, "monitor", str(now), "")
    elif all("sent" in row for row in state.get("inbox", {}).values()):
        return
    drain(path, state, send_local)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
