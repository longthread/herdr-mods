# Ports

A panel that lists the TCP ports listening on the machine of the space you're
viewing, with a checkbox to forward any of them to `localhost` on this
computer. Ctrl-clicking a `localhost` link printed by a terminal on another
machine forwards that port and opens the link. It works on every Herdr
machine: ssh ones, and the `docker exec` ones the devcontainers mod adds.

<!-- preview.png: not yet taken -->

## What you see

A narrow panel (300px when docked) on the theme's `chrome` background:

- **Header** (10×8px padding, bottom `border`): "Ports" (13px, semibold),
  then two small text buttons on the right, **Show all** / **Show fewer**
  (`accent` while showing all) and **Refresh** (`muted`).
- **One section for the viewed machine:**
  - The machine name (12px, semibold) and, when something is forwarded, the
    connection state on the right: "connected", "connecting…" or
    "reconnecting: …" (`blocked` while not connected).
  - One row per port (4×3px padding, 4px radius, `hover` background):
    - a 14px checkbox, an `accent` fill with "✓" when forwarded, a spinner while
      changing;
    - the port (48px, semibold);
    - the process name, or the address when there's no name (`muted`,
      truncated);
    - when forwarded, an `accent` link `localhost:<local port>`.
  - A forwarded port that stopped listening stays listed as "not listening",
    in `dim`, so it can be turned off.
- **Messages in place of the list:**
  - "This space is on this computer: its ports are already here."
  - "No space selected."
  - "<machine> isn't connected."
  - "loading…", "nothing listening", "only ephemeral ports".
- **Also forwarding:** forwards on other machines, each with its
  `localhost:<port>` link and a **Stop** button.
- **Footer** (11px, `dim`): "Tick a port to forward it here. Ctrl-click a
  localhost link in a remote terminal to forward and open it."

## How it behaves

- **Listing:** every 5 seconds while the window is visible, and right away
  when you switch space, it lists the viewed machine's ports with
  `exec("sh", ["-c", LIST], { on: machine })`:
  - `LIST` is `ss -tlnpH`, else `ss -tlnH`, else `cat /proc/net/tcp /proc/net/tcp6`
    (LISTEN rows only). Slim images without `ss` still list, just without
    process names.
  - Port 22 and Docker's DNS (`127.0.0.11`) are hidden.
  - Ports 32768 and up (Linux's ephemeral range) are hidden unless **Show all**
    is on, or they're forwarded.
- **Forwarding:**
  - Ticking a port runs `portfwd.py add <machine> <port> --wait 20`, and
    unticking runs `portfwd.py rm <machine> <port>`.
  - `portfwd.py` keeps one helper per machine: the hc terminal
    `pf-<machine>`, labelled `herdr.portfwd=<machine>`, started with `--rm`.
  - The helper holds one connection to the machine through its own hc target:
    `ssh -T <target>`, or the machine's `--via` command. Every forwarded port
    and connection is multiplexed over it.
  - The far end is a stdlib-only Python agent sent inline. It connects to
    `localhost:<port>` there, so services bound to 127.0.0.1 work.
  - Locally, it listens on `127.0.0.1` and `::1`, on the same port when that's
    free, otherwise on any free port.
  - The helper reconnects with backoff (1 to 30 seconds), and exits when its
    last forward is removed.
  - Clicking a `localhost:<port>` link opens it with `cx.open_url`.
- **Links** (`link.js`, for URL links matching `http(s)://localhost`,
  `127.0.0.1`, `0.0.0.0` or `[::1]`):
  - A link from a terminal on this computer passes through untouched.
  - One from another machine forwards that port, waiting up to 20 seconds,
    then opens the link rewritten to the local port. It uses `open` on macOS,
    `rundll32 url.dll,FileProtocolHandler` on Windows (never `cmd`, which would run a `&` in the link) and `xdg-open` elsewhere.
  - It shows a toast when the local port differs, when it's still connecting,
    or when forwarding failed.

## Built from

- **The mod's files:**
  - `mods/port-forward/main.js` (a `View`, the panel);
  - `link.js` (`handleLink`);
  - `portfwd.py` (Python 3 standard library only; the CLI and the helper);
  - `mod.json`.
- **`mod.json` settings:**
  - `"place": "none"`, `"size": 300`;
  - a URL `link_handlers` rule for local addresses;
  - a window overlay (340×560);
  - two palette entries: **Ports**, which opens a tab, and **Port forwarding
    window**, which opens the overlay.
- **From `herdr`:** `exec`, `machines`, `spaces`, `focused`, `theme`, `appHome`,
  `notify`, `checking`, `window`. From `os`: `platform`. From `gpui-kit`:
  `View`, `div`; from `gpui-base`: `v_flex`, `h_flex`.
- **Programs:**
  - on the viewed machine: `ss` or `cat`;
  - on this computer: `python3 portfwd.py`, `hc` (`machine ls`, `run`), and
    `ssh` or the machine's via command;
  - on the far end: `python3`.
- **Files:** a control socket per machine at
  `$XDG_RUNTIME_DIR/herdr-portfwd/<machine>.sock` (mode 600), or under
  `/tmp/herdr-portfwd-<uid>/` without `XDG_RUNTIME_DIR`.

## Watch out

- **The far end needs `python3`.** Images without it (many Node and Go dev
  containers) list their ports but can't forward. The helper's log says
  "transport closed before the remote agent started (is python3 on its
  PATH?)". You can watch it with `hc attach pf-<machine>`.
- **Security:**
  - Forwards listen only on `127.0.0.1` and `::1`, so other computers on your
    network can't use them, but any local process can.
  - The control socket is private to your user.
  - Forwarding reaches anything listening on the machine, including
    `127.0.0.1`-only services. That's the same access the hc machine already
    gives you.
- **Only the viewed machine is polled.** Forwards on other machines keep
  running and are listed under **Also forwarding**.
- **Login prompts** (ssh passwords, SSO) appear in the helper's terminal,
  `pf-<machine>`, once per helper.

## Done when

- `herdr-app check mods/port-forward` passes.
- On a space on this computer, the panel says "This space is on this
  computer: its ports are already here."
- On a space on another machine, it lists that machine's listening ports
  within 5 seconds, including on an image without `ss`.
- Ticking a port shows `localhost:<port>`. Opening it reaches the service on
  that machine, and `hc ls` shows `pf-<machine>`.
- Unticking the last forward on a machine ends `pf-<machine>`.
- Ctrl-clicking `http://localhost:<port>/` in a remote terminal opens the
  service in the browser, and the port shows as forwarded.
