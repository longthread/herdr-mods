// Ports: the TCP ports listening on each other machine, with a toggle to
// forward one to this computer (portfwd.py does the forwarding: one
// long-lived connection per machine, kept as an hc terminal pf-<machine>).
// Click a forwarded port's localhost link to open it in the browser.
// Terminal links to localhost on a remote machine forward themselves (link.js).

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, machines, spaces, focused, theme, appHome, notify, checking, window } from "herdr";

const PF = () => `${appHome()}/mods/port-forward/portfwd.py`;
const POLL_MS = 5000;
// Not worth listing: sshd, and Docker's embedded DNS.
const HIDE = (p) => p.port === 22 || p.addr.startsWith("127.0.0.11");
// Listening TCP sockets: ss when the machine has it (it names the process), else the kernel's
// tables, which slim container images still have.
const LIST = "ss -tlnpH 2>/dev/null || ss -tlnH 2>/dev/null || cat /proc/net/tcp /proc/net/tcp6";
// Linux's ephemeral range: random ports tools open for themselves (Claude Code,
// VS Code server, language servers). Hidden unless "Show all" or forwarded.
const EPHEMERAL = (port) => port >= 32768;

// /proc/net/tcp{,6} hex address → printable: IPv4 is one little-endian word, IPv6 four.
function procAddr(hex) {
  const words = hex.match(/.{8}/g) ?? [];
  const bytes = words.flatMap((w) => w.match(/../g).reverse().map((b) => parseInt(b, 16)));
  if (bytes.length === 4) return bytes.join(".");
  if (bytes.slice(0, 10).every((b) => !b) && bytes[10] === 255 && bytes[11] === 255) return bytes.slice(12).join(".");
  return bytes.every((b) => !b) ? "::" : bytes.some((b, i) => i < 15 ? b : b !== 1) ? "ipv6" : "::1";
}

// `ss -tlnH[p]` or /proc/net/tcp{,6} → [{port, addr, proc}], one per port.
function parseSs(text) {
  const byPort = new Map();
  for (const line of text.split("\n")) {
    const pm = line.trim().match(/^\d+: ([0-9A-F]+):([0-9A-F]{4}) [0-9A-F:]+ ([0-9A-F]{2}) /i);
    if (pm) {
      if (pm[3].toUpperCase() !== "0A") continue; // 0A: LISTEN
      const port = parseInt(pm[2], 16);
      if (!byPort.has(port)) byPort.set(port, { port, addr: procAddr(pm[1]), proc: "" });
      continue;
    }
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const local = cols[3];
    const i = local.lastIndexOf(":");
    const port = Number(local.slice(i + 1));
    if (!port) continue;
    const addr = local.slice(0, i).replace(/^\[|\]$/g, "").replace(/%.*$/, "");
    const proc = (line.match(/users:\(\("([^"]+)"/) || [])[1] || "";
    const prev = byPort.get(port);
    if (!prev) byPort.set(port, { port, addr, proc });
    else if (!prev.proc && proc) prev.proc = proc;
  }
  return [...byPort.values()].filter((p) => !HIDE(p)).sort((a, b) => a.port - b.port);
}

export default class Ports extends View {
  init(_props, cx) {
    this.ports = {}; // machine -> {list, error}
    this.fw = {}; // machine -> {rport: lport}
    this.conn = {}; // machine -> {ready, error}
    this.busy = {}; // "machine:port" -> true
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(POLL_MS, (cx) => {
      if (window()?.visible === false) return;
      this.refresh(cx);
    });
  }

  // The machine of the space being viewed: a name, null for this computer,
  // undefined when nothing is focused.
  current() {
    const id = focused()?.space;
    const s = id ? spaces().find((x) => x.id === id) : null;
    return s ? s.machine : undefined;
  }

  // Only the viewed machine is listed (and polled), when it's reachable.
  remotes() {
    const m = this.current();
    return m && machines().some((x) => x.name === m && x.layout !== "unavailable") ? [m] : [];
  }

  refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      try {
        await Promise.all([
          ...this.remotes().map(async (name) => {
            try {
              const r = await exec("sh", ["-c", LIST], { on: name, timeout: 10000 });
              this.ports[name] = r.code === 0 ? { list: parseSs(r.stdout) } : { list: this.ports[name]?.list || [], error: r.stderr.trim() || `ss exited ${r.code}` };
            } catch (e) {
              this.ports[name] = { list: this.ports[name]?.list || [], error: String(e) };
            }
          }),
          this.loadForwards(),
        ]);
      } finally {
        this.refreshing = false;
      }
      cx.notify();
    });
  }

  async loadForwards() {
    const r = await exec("python3", [PF(), "ls"], { timeout: 10000 }).catch(() => null);
    if (!r || r.code !== 0) return;
    const fw = {}, conn = {};
    for (const d of JSON.parse(r.stdout || "[]")) {
      fw[d.machine] = Object.fromEntries(d.forwards.map((f) => [f.rport, f.lport]));
      conn[d.machine] = { ready: d.ready, error: d.error };
    }
    this.fw = fw;
    this.conn = conn;
  }

  toggle(machine, port, cx) {
    const key = `${machine}:${port}`;
    if (this.busy[key]) return;
    const on = this.fw[machine]?.[port] != null;
    this.busy[key] = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const args = on ? ["rm", machine, String(port)] : ["add", machine, String(port), "--wait", "20"];
      const r = await exec("python3", [PF(), ...args], { timeout: 40000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      let out = null;
      try { out = r.code === 0 ? JSON.parse(r.stdout) : null; } catch { /* reported below */ }
      if (!out || out.error) {
        notify({ title: `Couldn't ${on ? "stop" : "start"} forwarding ${key}`, body: (out?.error || r.stderr || r.stdout).trim().slice(-300), level: "error" });
      }
      await this.loadForwards();
      delete this.busy[key];
      cx.notify();
    });
  }

  open(lport, cx) {
    cx.open_url(`http://localhost:${lport}/`);
  }

  render(cx) {
    const t = theme();
    const names = this.remotes();
    const cur = this.current();
    // Switched to another machine's space: list it now, not at the next poll.
    if (cur !== this.shownMachine) {
      this.shownMachine = cur;
      if (names.length && !this.ports[names[0]]) this.refresh(cx);
    }
    const others = Object.entries(this.fw)
      .filter(([m]) => m !== cur)
      .flatMap(([m, f]) => Object.entries(f).map(([rport, lport]) => ({ m, rport: Number(rport), lport })));
    const empty = cur === null
      ? "This space is on this computer: its ports are already here."
      : cur === undefined ? "No space selected."
      : `${cur} isn't connected.`;
    const section = (name) => {
      const info = this.ports[name];
      const fw = this.fw[name] || {};
      const conn = this.conn[name];
      const all = info?.list || [];
      const list = this.showAll ? [...all] : all.filter((p) => !EPHEMERAL(p.port) || fw[p.port] != null);
      const hidden = all.length - list.length;
      // Forwards whose port no longer listens there still show, so they can be turned off.
      for (const rport of Object.keys(fw).map(Number)) {
        if (!list.some((p) => p.port === rport)) list.push({ port: rport, addr: "", proc: "not listening", gone: true });
      }
      list.sort((a, b) => a.port - b.port);
      const status = conn && Object.keys(fw).length ? (conn.ready ? "connected" : conn.error ? `reconnecting: ${conn.error}` : "connecting…") : "";
      return v_flex().gap(2).child(
        h_flex().justify_between().items_center().pt(6).pb(2)
          .child(div().text_size(12).font_semibold().text_color(t.foreground).truncate().child(name))
          .child(div().text_size(11).text_color(conn && !conn.ready ? t.blocked : t.dim).truncate().child(status)),
      ).when(!info, (el) => el.child(div().text_size(12).text_color(t.dim).child("loading…")))
        .when(!!info?.error, (el) => el.child(div().text_size(11).text_color(t.blocked).child(info.error.slice(0, 200))))
        .when(!!info && !list.length, (el) => el.child(div().text_size(12).text_color(t.dim).child(hidden ? "only ephemeral ports" : "nothing listening")))
        .children(list.map((p) => {
          const key = `${name}:${p.port}`;
          const lport = fw[p.port];
          const on = lport != null;
          const busy = !!this.busy[key];
          const box = div().w(14).h(14).rounded(3).border(1).flex_none()
            .border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background)
            .items_center().justify_center().text_size(10).text_color(t.accent_foreground)
            .child(busy ? div().child("⠋").frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 90) : on ? "✓" : "");
          return h_flex().id(`p-${key}`).gap(8).items_center().px(4).py(3).rounded(4)
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.toggle(name, p.port, cx))
            .child(box)
            .child(div().w(48).flex_none().text_size(12).font_semibold().text_color(p.gone ? t.dim : t.foreground).child(String(p.port)))
            .child(div().flex_1().text_size(11).text_color(t.muted).truncate().child(p.proc || p.addr))
            .when(on, (el) => el.child(
              div().id(`o-${key}`).text_size(11).text_color(t.accent).flex_none()
                .hover((s) => s.bg(t.raised)).px(4).rounded(3)
                .on_click((_e, cx) => { cx.stop_propagation(); this.open(lport, cx); })
                .child(`localhost:${lport}`)));
        }));
    };

    return v_flex().size_full().bg(t.chrome).text_color(t.foreground).child(
      h_flex().justify_between().items_center().px(10).py(8).border_b(1).border_color(t.border)
        .child(div().text_size(13).font_semibold().child("Ports"))
        .child(h_flex().gap(2)
          .child(div().id("show-all").text_size(11).text_color(this.showAll ? t.accent : t.muted).px(6).py(2).rounded(4)
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.showAll = !this.showAll; cx.notify(); })
            .child(this.showAll ? "Show fewer" : "Show all"))
          .child(div().id("refresh").text_size(11).text_color(t.muted).px(6).py(2).rounded(4)
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.refresh(cx)).child("Refresh"))),
    ).child(
      v_flex().id("ports-list").flex_1().overflow_y_scrollbar().px(8).pb(8)
        .when(!names.length, (el) => el.child(div().pt(8).text_size(12).text_color(t.dim).child(empty)))
        .children(names.map(section))
        .when(others.length > 0, (el) => el.child(
          v_flex().gap(2).pt(12).child(div().text_size(11).font_semibold().text_color(t.muted).child("Also forwarding"))
            .children(others.map(({ m, rport, lport }) => {
              const key = `${m}:${rport}`;
              return h_flex().id(`x-${key}`).gap(6).items_center().px(4).py(2).rounded(4)
                .child(div().flex_1().text_size(11).text_color(t.muted).truncate().child(`${m}:${rport}`))
                .child(div().id(`xo-${key}`).text_size(11).text_color(t.accent).px(4).rounded(3)
                  .hover((s) => s.bg(t.raised)).on_click((_e, cx) => { cx.stop_propagation(); this.open(lport, cx); })
                  .child(`localhost:${lport}`))
                .child(div().id(`xs-${key}`).text_size(11).text_color(t.dim).px(4).rounded(3)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => this.toggle(m, rport, cx))
                  .child(this.busy[key] ? "…" : "Stop"));
            })))),
    ).child(
      div().px(10).py(6).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child("Tick a port to forward it here. Ctrl-click a localhost link in a remote terminal to forward and open it."),
    );
  }
}
