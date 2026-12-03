#!/usr/bin/env python3
"""herdr-bus relay: delivers messages from linked dev containers to Herdr terminals.

The devcontainers mod starts it as the hc terminal "herdr-bus" and lists the linked containers
in machines.json. It follows `hc events --doc bus-out-*` on this computer's core and inside each
container, through the same `docker exec` command hc reaches it with, so no port is opened anywhere.
`herdr-send` in a container writes a message as a bus-out-<id> document; the relay delivers it
with this computer's hc and writes the result back into that document.

The machine a message came from is the stream it arrived on, so a container can't pose as another.
Only terminals labelled herdr-bus=on with an agent in the foreground receive messages, and only on this
computer or a linked container: text typed into a bare shell would run as a command.
"""
import base64, json, os, re, shlex, subprocess, threading, time

MACHINES = os.path.expanduser("~/.local/state/herdr-bus/machines.json")  # {"name": "via command"}, from the mod
OPT_IN = ("herdr-bus", "on")
MAX_CHARS = 4000
NAME = r"[a-z0-9_-]{1,32}"
ADDRESS = re.compile(rf"^(?:({NAME})/)?({NAME})$")
# Ends when the relay closes its stdin: docker exec leaves the far process running when the client dies.
STREAM = ('exec 3<&0; PATH="$HOME/.local/bin:$PATH"; hc events --doc "bus-out-*" --json & p=$!; '
          '(cat <&3 >/dev/null; kill $p 2>/dev/null) & wait $p')


class Refused(Exception):
    pass


def core(method, timeout=20, **params):
    """One JSON-RPC call to this computer's hc core. The timeout stays under herdr-send's 30 s wait."""
    req = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}) + "\n"
    try:
        out = subprocess.run(["hc", "connect"], input=req, capture_output=True, text=True, timeout=timeout).stdout
    except subprocess.TimeoutExpired:
        raise Refused(f"{method} timed out")
    for line in out.splitlines():
        msg = json.loads(line)
        if msg.get("id") == 1:
            if "error" in msg:
                err = msg["error"]
                raise Refused(f"{(err.get('data') or {}).get('kind') or err.get('message')}")
            return msg["result"]
    raise Refused("no answer from hc")


def resolve(to, linked):
    """The terminals a message to `to` reaches. A `#topic` will resolve to the terminals
    subscribed to it (a label); for now only direct addresses exist."""
    if to.startswith("#"):
        raise Refused("topics aren't supported yet")
    m = ADDRESS.match(to)
    if not m:
        raise Refused(f"bad address {to}: use t7, a name, or machine/t7")
    if m[1] and m[1] not in linked:
        raise Refused(f"{m[1]} isn't a linked dev container")
    return [to]


def clean(text):
    # No escape sequences or control keys reach the recipient's terminal; tabs and newlines stay.
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "", text)[:MAX_CHARS]


def deliver(address, origin, text):
    try:
        t = core("terminal.get", terminal=address)
    except Refused as e:
        raise Refused(f"{address}: {e}")
    if t.get("labels", {}).get(OPT_IN[0]) != OPT_IN[1]:
        raise Refused(f"{address} doesn't accept messages (its owner can run: hc label {address} herdr-bus=on)")
    status = t.get("status") or {}
    if not status.get("app") or status.get("state") not in ("idle", "working"):
        raise Refused(f"{address} has no agent ready to read it (state: {status.get('state') or 'no agent'})")
    # `if` makes hc refuse when the status changed since terminal.get, e.g. the agent exited to a shell.
    # The reply hint lets a recipient without the herdr-bus plugin answer.
    hint = "" if origin.endswith("?") else f'\n(reply with: herdr-send {origin} "<message>")'
    core("terminal.send", terminal=address, text=f"[herdr-bus from {origin}] {text}{hint}", **{"if": status["state"]})


def handle(machine, doc, linked):
    """machine None: a document in this computer's own core, from one of its terminals."""
    on = {"on": machine} if machine else {}
    d = core("doc.get", name=doc, **on)
    v = d.get("value")
    if d.get("version") != 1 or not isinstance(v, dict):
        return  # already answered, or deleted
    sender = v.get("from") if re.fullmatch(NAME, str(v.get("from"))) else "?"
    origin = f"{machine}/{sender}" if machine else sender
    try:
        text = clean(base64.b64decode(str(v.get("b64", "")), validate=True).decode("utf-8", "replace"))
        if not text.strip():
            raise Refused("empty message")
        for address in resolve(str(v.get("to", "")), linked):
            deliver(address, origin, text)
        result = "delivered"
    except (Refused, ValueError) as e:
        result = f"not delivered: {e}"
    print(clean(f"{origin} -> {v.get('to')}: {result}")[:300], flush=True)
    core("doc.set", name=doc, value={**v, "result": result.replace('"', "'")}, version=1, **on)


class Follower(threading.Thread):
    """Follows one machine's bus-out documents (machine None: this computer's); reconnects while
    the machine stays linked."""

    def __init__(self, machine, via, relay):
        super().__init__(daemon=True)
        self.machine, self.via, self.relay, self.proc, self.stopped = machine, via, relay, None, False

    def run(self):
        while not self.stopped:
            line = f"exec {self.via} {shlex.quote(STREAM)}" if self.via else STREAM  # exec: stop() kills the stream itself
            self.proc = subprocess.Popen(line, shell=True, stdin=subprocess.PIPE,
                                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            for line in self.proc.stdout:
                try:
                    data = json.loads(line).get("params", {}).get("data", {})
                except ValueError:
                    continue
                if not self.stopped and data.get("version") == 1 and str(data.get("name", "")).startswith("bus-out-"):
                    threading.Thread(target=self.safe_handle, args=(data["name"],), daemon=True).start()
            self.proc.wait()
            time.sleep(5)

    def safe_handle(self, doc):
        try:
            handle(self.machine, doc, set(self.relay))
        except Exception as e:  # one bad message never stops the stream
            print(clean(f"{self.machine or 'this computer'}/{doc}: {e}")[:300], flush=True)

    def stop(self):
        self.stopped = True
        if self.proc:
            self.proc.stdin.close()  # ends the stream's `cat`, which ends hc events (the host one has no exec)
            self.proc.kill()


def main():
    followers, seen = {}, None
    Follower(None, None, followers).start()
    while True:
        try:
            st = os.stat(MACHINES)
            stamp = (st.st_mtime_ns, st.st_size)
        except FileNotFoundError:
            stamp = None
        if stamp != seen:
            seen = stamp
            try:
                with open(MACHINES) as f:
                    want = json.load(f)
            except (OSError, ValueError):
                want = {}
            for name in [n for n, fl in followers.items() if want.get(n) != fl.via]:
                followers.pop(name).stop()
            for name, via in want.items():
                if name not in followers and re.fullmatch(NAME, name):
                    followers[name] = Follower(name, via, followers)
                    followers[name].start()
            print(f"following: {', '.join(sorted(followers)) or 'none'}", flush=True)
        time.sleep(5)  # shortcut: polls one local file's mtime for the list of containers


if __name__ == "__main__":
    main()
