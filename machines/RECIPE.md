# Machines

A panel listing the Herdr machines this computer has added, and whether each
is connected. A machine that needs a login gets a **Log in** button, and a
toast that does the same. Logging in happens in a tab, where ssh has a
terminal for a password prompt or a browser (SSO) login, and then Herdr
reconnects at once.

<!-- preview.png: not yet taken -->

## What you see

- **Header:** "Machines" (15px, semibold, `foreground`), then, only when
  listing failed, "can't list machines: …" in `blocked`.
- **One row per machine** (10×6px padding, 6px radius, `surface` fill, 1px
  `border`):
  - an 8px dot: `done` when connected, `working` when connecting, `blocked`
    otherwise;
  - the name (semibold, `foreground`), and below it, in `dim`, the state
    with `_` shown as a space and the ssh target (or "via command");
  - for a machine that's neither connected nor connecting, a button on the
    right: **Log in** for `needs_login`, **Reconnect** for anything else,
    and "Opening…" while its tab opens.
- With no machines: "No other machines. Add one with hc machine add."
- **On your other machines** (only when there are any): a heading in
  `foreground`, then one bordered row per machine that one of your machines
  has added and this computer hasn't:
  - its name (semibold), and "on <machine> · <state>" in `dim`;
  - an **Add here** button ("Adding…" while it runs).
- **Footer** (11px, `dim`): "Log in opens a tab where ssh can ask for your
  password or open the browser, then reconnects."

## How it behaves

- **Listing:** `hc machine ls --json` on open and then every 10 seconds.
- **Toast:** the first time a machine is seen in `needs_login`, it posts a
  `warning` toast, "<name> needs a login". Clicking it runs the
  `machines.login` mod command. It doesn't toast again until the machine has
  connected.
- **`machines.login`** (the toast's click) logs in to every machine it toasted
  about that hasn't connected since.
- **Log in / Reconnect** runs `python3 <mod folder>/login <name>`:
  - It starts the hc terminal `login-<name>` on this computer, with `--rm`,
    and gives it a tab (`herdr-app do terminal.keep --place tab`). If that
    terminal is already running, it shows that one.
  - **In the tab:**
    1. For an ssh machine, it runs `ssh <target> true`, where ssh has a
       terminal: a password prompt, or NetBird's browser login. On failure
       the tab says so and waits for Enter.
    2. It runs `hc machine login <name>`, then checks `hc machine ls`. When
       the machine is connected, the tab closes after 2 seconds. Otherwise it
       says "<name> is still not connected (<state>)" and waits for Enter.
       `hc machine login` exits 0 even when the login didn't work.
- **Finding machines of machines:** on open, and then at most once a minute,
  it runs `hc machine ls --json` on every connected machine
  (`exec(…, { on })`). It drops the ones whose `id` is this computer's (from
  `~/.local/state/herdr-core/default/core.json`) or already in this
  computer's list. A container reached from two computers has the same id on
  both.
- **Add here:**
  - It installs `herdr-through` as `~/.local/bin/herdr-through` (when it
    differs).
  - It runs `hc machine add --via '<home>/.local/bin/herdr-through <machine>
    --name <name>' --name <machine>-<name>` (lowercased, other characters as
    `-`, at most 32), then shows a toast.
- **herdr-through** (Python 3) looks up the middle machine in `hc machine ls`.
  It then execs either its ssh (with hc's own options: `-T`, `BatchMode=yes`,
  `ConnectTimeout=10`, keep-alives) or its via line.
- **On the middle machine**, in that same connection, a short `python3` step
  reads that machine's `hc machine ls`. It takes the inner machine's `--via`
  line, or `ssh -T -o BatchMode=yes [-p <port>] -- <host>` for an ssh target
  (which must match `[A-Za-z0-9_.@-]+`). Then it runs
  `sh -c '<that command> "$1"' sh <hc's line>`. Looking it up on every
  connection means a rebuilt container or another **Connect as** user there
  needs nothing here.
- **`login --host <host>`** finds the ssh machines whose `ssh -G <target>`
  hostname is `<host>`, and opens a tab for each.

### netbird-ssh-quiet (optional)

- **What it is:** an ssh `ProxyCommand` that `~/.ssh/config` sets for ssh
  without a terminal to NetBird SSH hosts:
  `Match exec "test ! -t 0 </proc/$PPID/fd/0" exec "/usr/bin/netbird ssh detect %h %p"`.
  `Match exec` doesn't get ssh's stdin, so the check reads ssh's own
  (`$PPID`).
- **It tries** `netbird ssh proxy --no-browser <host> <port>` with the ssh
  connection as stdin and stdout, and watches NetBird's stderr. NetBird reads
  nothing from the connection before the login, so a held connection can be
  tried again intact.
- **On "authentication required" or "SSO login"** it kills that try and
  touches `needed`. For `QUIET` seconds (60) after that, new connections skip
  the try and go straight to waiting.
- **Waiting:** it writes `<pid> <host>` to `pending`, then sends `TERM` to the
  one there before, which refuses itself. Every second each waiter checks
  it's still the one in `pending`, and refuses itself if not, so connections
  arriving together leave one. After `HOLD` seconds (300) it refuses
  ("Permission denied (NetBird SSO login needed …)"). hc reads that as
  `needs_login` and retries slowly.
- **`release`** logs in for the pending host (or, if none is pending, the
  last one, from `last`) in a detached process of its own:
  `ssh -o BatchMode=yes -o ConnectTimeout=<LOGIN_WAIT> -o ProxyCommand="netbird ssh proxy %h %p" <host> true`.
  The `-o ProxyCommand` wins over the `Match` block, so it skips the gate.
  `LOGIN_WAIT` (300) gives time for the browser login. On success it removes
  `needed` and sends `TERM` to the pending one, so its owner retries at once
  and finds the cached login. Only one login runs at a time (`login`); its
  output goes to `login.log`. `status` shows the pending one and any login.
  - **Why not let the pending one log in:** herdr-core's ssh has
    `ConnectTimeout=10`, which with a `ProxyCommand` also covers the banner
    exchange. It kills the proxy 10 s after starting it, so a released
    connection died mid-login, with NetBird's localhost callback listener,
    and the browser's callback URL was unreachable. `install` copies the script to
  `~/.local/bin` and adds the `~/.ssh/config` block once, after a backup.
- **The notification:** at most once per `NOTIFY` seconds (1800), a detached
  `notify-send -A release="Log in"` in its own process group, whose id is kept in
  `notifier`. Clicking it runs `release`. Posting one first kills the last
  one's group, and each is ended after `NOTIFY` seconds (`timeout`), so at most
  one is ever waiting. It holds none
  of the proxy's file descriptors, because ssh and hc wait for its stderr to
  close.
- **State** is kept in `$XDG_RUNTIME_DIR/netbird-ssh-quiet/` (mode 700):
  `pending`, `needed`, `notified`, `notifier`, `last`, `login`, `login.log`.

## Built from

- **The mod's files:** `main.js` (a `View`), `login` (Python 3 standard
  library), `mod.json` (`"place": "none"`, `"size": 300`, a **Machines**
  palette entry that opens a tab). Separately, `netbird-ssh-quiet` (sh).
- **From `herdr`:** `exec`, `appHome`, `notify` (with `action`), `theme`,
  `checking`, `nextCommand`. From `gpui-kit`: `View`, `div`; from
  `gpui-base`: `v_flex`, `h_flex`.
- **Programs:** `hc` (`machine ls`, `machine login`, `run`, `ls`),
  `herdr-app do terminal.keep`, `ssh`, `python3`. The wrapper also uses
  `netbird`, `notify-send` and `setsid`.

## Watch out

- **It only watches while it's shown.** A mod runs only while its tab or
  panel is visible. The wrapper's desktop notification is what reaches you
  otherwise.
- **`hc machine login` can't log in by itself.** It asks herdr-core to
  reconnect, and herdr-core's ssh has no terminal. That's why the tab runs
  ssh first.
- **NetBird keeps no logins by default.** Then the tab's login can't serve
  herdr-core's next connection. Set `netbird up --ssh-jwt-cache-ttl 600`. The
  far end refuses tokens older than 10 minutes.
- **Each added machine is one more connection** to the middle machine. That's
  plain ssh with keys over a private network (NetBird's network included), but
  a middle machine behind NetBird SSH would ask for a login per connection.
- **The middle machine needs `python3`**, and an inner machine renamed there
  breaks the link: add it again under the new name.
- **Names go into a shell line:** machine names and ssh targets must match
  `[A-Za-z0-9_.@-]+`, or `login` refuses.

## Done when

- `herdr-app check mods/machines` passes.
- The panel lists every machine in `hc machine ls` with its state.
- A machine in `needs_login` shows **Log in** and posts one toast. Clicking
  either opens a `login-<name>` tab. Once the login works, the machine shows
  connected and the tab closes.
- A login that fails leaves the tab open with the reason.
- **On your other machines** lists a dev container that another of your
  machines has added, and leaves out the ones you already have. **Add here**
  makes `<machine>-<name>` connected here, with the same id. Its terminals show
  in `hc ls`, and they're the same terminals the other machine sees.
- With the wrapper installed and no NetBird login, `ssh <netbird host> true
  </dev/null` waits with no window and shows one notification. A second one
  replaces it, and the first fails with "Permission denied (NetBird SSO login
  needed …)". `netbird-ssh-quiet release` opens one browser login for the
  waiting host that stays open until you finish it, then the waiting one is
  refused and its retry connects with the cached login. The same `ssh` in a terminal opens NetBird's browser login.
