#!/usr/bin/env python3
"""Forward TCP ports from herdr machines to this computer.

One daemon per machine holds ONE long-lived transport to it (the machine's own
`hc machine` target: ssh, or its --via command) and multiplexes every forwarded
port and connection over it, so a login (ssh, or an SSO prompt) happens once per
daemon, not once per connection. The far end is a tiny stdlib-only Python
agent sent inline; it connects to localhost:<port> on that machine, so
services bound to 127.0.0.1 there are reachable too.

  portfwd.py add <machine> <port> [--lport N] [--wait SECONDS]
  portfwd.py rm <machine> <port>
  portfwd.py ls
  portfwd.py stop <machine>
  portfwd.py daemon <machine>        (started for you by `add`, as an hc terminal)

Output is JSON. Daemons run as hc terminals named pf-<machine>; watch one with
`hc attach pf-<machine>` (logs, and any login prompt the transport shows).
"""
import asyncio
import base64
import functools
import json
import os
import shlex
import socket
import struct
import subprocess
import sys
import time

RUN = os.path.join(os.environ.get("XDG_RUNTIME_DIR") or f"/tmp/herdr-portfwd-{os.getuid()}", "herdr-portfwd")
HDR = struct.Struct(">BII")  # kind, connection id, payload length
OPEN, DATA, CLOSE, OPENED, FAIL = 1, 2, 3, 4, 5
MAGIC = b"\x00HPFW1\n"

# The far end. Runs on the machine, speaks frames on stdin/stdout.
REMOTE = r'''
import asyncio,struct,os
H=struct.Struct(">BII")
async def main():
    loop=asyncio.get_running_loop()
    r=asyncio.StreamReader(limit=1<<22)
    await loop.connect_read_pipe(lambda:asyncio.StreamReaderProtocol(r),os.fdopen(0,"rb",0))
    t,p=await loop.connect_write_pipe(asyncio.streams.FlowControlMixin,os.fdopen(1,"wb",0))
    w=asyncio.StreamWriter(t,p,None,loop)
    conns={}
    def send(k,c,d=b""): w.write(H.pack(k,c,len(d))+d)
    async def pump(c,sr):
        try:
            while True:
                d=await sr.read(65536)
                if not d: break
                send(2,c,d); await w.drain()
        except Exception: pass
        s=conns.pop(c,None)
        if s is not None:
            send(3,c); s.close()
    async def opener(c,port):
        try:
            sr,sw=await asyncio.open_connection("localhost",port)
        except Exception as e:
            if conns.pop(c,None) is not None: send(5,c,str(e).encode()[:300])
            return
        q=conns.get(c)
        if not isinstance(q,list): sw.close(); return
        conns[c]=sw
        for d in q: sw.write(d)
        send(4,c)
        asyncio.ensure_future(pump(c,sr))
    w.write(b"\x00HPFW1\n")
    while True:
        try:
            h=await r.readexactly(9)
            k,c,n=H.unpack(h)
            d=await r.readexactly(n) if n else b""
        except asyncio.IncompleteReadError:
            break
        if k==1:
            conns[c]=[]; asyncio.ensure_future(opener(c,int(d)))
        elif k==2:
            s=conns.get(c)
            if isinstance(s,list): s.append(d)
            elif s is not None: s.write(d)
        elif k==3:
            s=conns.pop(c,None)
            if s is not None and not isinstance(s,list): s.close()
asyncio.run(main())
'''


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def sock_path(machine):
    return os.path.join(RUN, f"{machine}.sock")


def machine_info(machine):
    out = subprocess.run(["hc", "machine", "ls", "--json"], capture_output=True, text=True, check=True).stdout
    for m in json.loads(out)["machines"]:
        if m["name"] == machine:
            return m
    raise SystemExit(f"no herdr machine named {machine!r} (see `hc machine ls`)")


def transport_cmd(machine):
    m = machine_info(machine)
    code = base64.b64encode(REMOTE.encode()).decode()
    line = f'python3 -u -c "import base64;exec(base64.b64decode(\'{code}\'))"'
    if m.get("via"):
        # A --via target is an sh line that takes the remote line as its last argument.
        return ["sh", "-c", m["target"] + " " + shlex.quote(line)]
    return ["ssh", "-T", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3", m["target"], line]


class Daemon:
    def __init__(self, machine):
        self.machine = machine
        self.forwards = {}  # rport -> {"lport": int, "servers": [Server]}
        self.conns = {}  # cid -> StreamWriter (local side)
        self.next_cid = 1
        self.w = None
        self.proc = None
        self.ready = asyncio.Event()
        self.error = None
        self.done = asyncio.Event()

    # -- transport ---------------------------------------------------------
    def send(self, kind, cid, data=b""):
        if self.w is not None and not self.w.is_closing():
            self.w.write(HDR.pack(kind, cid, len(data)) + data)

    async def transport_loop(self):
        backoff = 1
        while not self.done.is_set():
            try:
                cmd = transport_cmd(self.machine)
                log(f"connecting to {self.machine} ...")
                self.proc = await asyncio.create_subprocess_exec(
                    *cmd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=1 << 22)
                r, self.w = self.proc.stdout, self.proc.stdin
                tail = b""
                while not tail.endswith(MAGIC):
                    b = await r.read(1)
                    if not b:
                        raise EOFError("transport closed before the remote agent started (is python3 on its PATH?)")
                    tail = (tail + b)[-len(MAGIC):]
                self.ready.set()
                self.error = None
                backoff = 1
                log(f"connected to {self.machine}")
                while True:
                    kind, cid, n = HDR.unpack(await r.readexactly(HDR.size))
                    data = await r.readexactly(n) if n else b""
                    sw = self.conns.get(cid)
                    if kind == DATA and sw is not None:
                        sw.write(data)
                    elif kind in (CLOSE, FAIL):
                        if kind == FAIL:
                            log(f"connection {cid}: remote refused: {data.decode(errors='replace')}")
                        sw = self.conns.pop(cid, None)
                        if sw is not None:
                            sw.close()
            except (EOFError, asyncio.IncompleteReadError, ConnectionError, OSError, subprocess.CalledProcessError) as e:
                self.error = str(e) or type(e).__name__
            self.ready.clear()
            for sw in self.conns.values():
                sw.close()
            self.conns.clear()
            if self.proc and self.proc.returncode is None:
                self.proc.kill()
            if self.done.is_set():
                break
            log(f"transport lost ({self.error}); retrying in {backoff}s")
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30)

    # -- local listeners ---------------------------------------------------
    async def handle(self, rport, sr, sw):
        if not self.ready.is_set():
            try:
                await asyncio.wait_for(self.ready.wait(), 60)
            except asyncio.TimeoutError:
                sw.close()
                return
        cid = self.next_cid
        self.next_cid += 1
        self.conns[cid] = sw
        self.send(OPEN, cid, str(rport).encode())
        try:
            while cid in self.conns:
                data = await sr.read(65536)
                if not data:
                    break
                self.send(DATA, cid, data)
                await self.w.drain()
        except (ConnectionError, OSError):
            pass
        if self.conns.pop(cid, None) is not None:
            self.send(CLOSE, cid)
            sw.close()

    async def add(self, rport, lport=None, wait=0):
        if rport not in self.forwards:
            servers, chosen = [], None
            for want in ([lport] if lport else []) + [rport, 0]:
                try:
                    s = await asyncio.start_server(functools.partial(self.handle, rport), "127.0.0.1", want)
                except OSError:
                    continue
                servers.append(s)
                chosen = s.sockets[0].getsockname()[1]
                break
            if chosen is None:
                raise OSError("could not bind a local port")
            try:  # also ::1, so "localhost" resolving to IPv6 first still lands here
                servers.append(await asyncio.start_server(functools.partial(self.handle, rport), "::1", chosen))
            except OSError:
                pass
            self.forwards[rport] = {"lport": chosen, "servers": servers}
            log(f"forwarding localhost:{chosen} -> {self.machine}:{rport}")
        if wait and not self.ready.is_set():
            try:
                await asyncio.wait_for(self.ready.wait(), wait)
            except asyncio.TimeoutError:
                pass
        return self.state(rport)

    def rm(self, rport):
        f = self.forwards.pop(rport, None)
        if f:
            for s in f["servers"]:
                s.close()
            log(f"stopped forwarding {self.machine}:{rport}")
        if not self.forwards:
            self.done.set()

    def state(self, rport=None):
        fw = [{"rport": r, "lport": f["lport"]} for r, f in sorted(self.forwards.items())]
        out = {"machine": self.machine, "ready": self.ready.is_set(), "error": self.error, "forwards": fw}
        if rport is not None:
            out.update(rport=rport, lport=self.forwards[rport]["lport"])
        return out

    # -- control socket ----------------------------------------------------
    async def control(self, sr, sw):
        try:
            req = json.loads(await sr.readline())
            op = req.get("op")
            if op == "add":
                resp = await self.add(int(req["rport"]), req.get("lport"), float(req.get("wait") or 0))
            elif op == "rm":
                self.rm(int(req["rport"]))
                resp = self.state()
            elif op == "ls":
                resp = self.state()
            elif op == "stop":
                self.done.set()
                resp = {"stopped": True}
            else:
                resp = {"error": f"unknown op {op!r}"}
        except Exception as e:  # report, never die on a bad request
            resp = {"error": str(e)}
        sw.write((json.dumps(resp) + "\n").encode())
        await sw.drain()
        sw.close()

    async def run(self):
        os.makedirs(RUN, mode=0o700, exist_ok=True)
        path = sock_path(self.machine)
        if os.path.exists(path):
            os.unlink(path)
        ctl = await asyncio.start_unix_server(self.control, path)
        os.chmod(path, 0o600)
        log(f"port forwarder for {self.machine}; control socket {path}")
        t = asyncio.ensure_future(self.transport_loop())
        await self.done.wait()
        ctl.close()
        if os.path.exists(path):
            os.unlink(path)
        for f in self.forwards.values():
            for s in f["servers"]:
                s.close()
        if self.proc and self.proc.returncode is None:
            self.proc.kill()
        t.cancel()
        log("no forwards left; exiting")


# -- client side ---------------------------------------------------------------
def request(machine, req, timeout=40):
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(timeout)
    s.connect(sock_path(machine))
    s.sendall((json.dumps(req) + "\n").encode())
    buf = b""
    while not buf.endswith(b"\n"):
        b = s.recv(65536)
        if not b:
            break
        buf += b
    return json.loads(buf)


def alive(machine):
    try:
        request(machine, {"op": "ls"}, timeout=3)
        return True
    except OSError:
        return False


def ensure_daemon(machine):
    if alive(machine):
        return
    machine_info(machine)  # fail early on an unknown name
    subprocess.run(["hc", "run", "--bg", "--json", "--no-parent", "--rm", "--name", f"pf-{machine}"[:32],
                    "--label", f"herdr.portfwd={machine}", "--cwd", os.path.expanduser("~"), "--",
                    sys.executable, os.path.abspath(__file__), "daemon", machine],
                   check=True, capture_output=True)
    for _ in range(100):
        if alive(machine):
            return
        time.sleep(0.1)
    raise SystemExit(f"port forwarder for {machine} did not start (hc attach pf-{machine})")


def main(argv):
    if not argv:
        raise SystemExit(__doc__)
    cmd, rest = argv[0], argv[1:]
    if cmd == "daemon":
        asyncio.run(Daemon(rest[0]).run())
        return
    if cmd == "add":
        machine, rport = rest[0], int(rest[1])
        opts = dict(zip(rest[2::2], rest[3::2]))
        wait = float(opts.get("--wait", 25))
        ensure_daemon(machine)
        req = {"op": "add", "rport": rport, "wait": wait}
        if "--lport" in opts:
            req["lport"] = int(opts["--lport"])
        out = request(machine, req, timeout=wait + 10)
    elif cmd == "rm":
        out = request(rest[0], {"op": "rm", "rport": int(rest[1])}) if alive(rest[0]) else {"machine": rest[0], "forwards": []}
    elif cmd == "stop":
        out = request(rest[0], {"op": "stop"}) if alive(rest[0]) else {"stopped": True}
    elif cmd == "ls":
        out = []
        if os.path.isdir(RUN):
            for f in sorted(os.listdir(RUN)):
                if f.endswith(".sock"):
                    try:
                        out.append(request(f[:-5], {"op": "ls"}, timeout=3))
                    except OSError:
                        os.unlink(os.path.join(RUN, f))  # stale
    else:
        raise SystemExit(__doc__)
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1:])
