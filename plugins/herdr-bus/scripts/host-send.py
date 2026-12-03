#!/usr/bin/env python3
"""host-send <to> <message>: from your computer, message an agent the way the herdr-bus relay does.
Only terminals labelled herdr-bus=on with an agent idle or working receive it: typed into a bare
shell, the text would run as a command."""
import json, os, re, subprocess, sys

NAME = r"[a-z0-9_-]{1,32}"


def fail(msg, code=1):
    print(f"herdr-bus: {msg}", file=sys.stderr)
    sys.exit(code)


def hc(*args):
    return subprocess.run(["hc", *args, "--json"], capture_output=True, text=True, timeout=20)


def main():
    if len(sys.argv) < 3:
        fail("usage: send <t7|name|machine/t7> <message>", 2)
    to = sys.argv[1]
    if not re.fullmatch(rf"(?:{NAME}/)?{NAME}", to):
        fail(f"bad address {to}: use t7, a name, or machine/t7", 2)
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "", " ".join(sys.argv[2:]))[:4000]
    if not text.strip():
        fail("empty message", 2)
    got = hc("get", to)
    if got.returncode != 0:
        fail(f"{to}: {got.stdout.strip() or got.stderr.strip()}")
    t = json.loads(got.stdout)
    if t.get("labels", {}).get("herdr-bus") != "on":
        fail(f"{to} doesn't accept messages (its owner can run: hc label {to} herdr-bus=on)")
    status = t.get("status") or {}
    if not status.get("app") or status.get("state") not in ("idle", "working"):
        fail(f"{to} has no agent ready to read it (state: {status.get('state') or 'no agent'})")
    me = os.environ.get("HC_TERMINAL_ID", "")
    me = me if re.fullmatch(NAME, me) else "?"
    sent = hc("send", "--if", status["state"], to, f"[herdr-bus from {me}] {text}")
    if sent.returncode != 0:
        fail(f"{to}: {sent.stdout.strip() or sent.stderr.strip()}")
    print(f"delivered to {to}")


if __name__ == "__main__":
    main()
