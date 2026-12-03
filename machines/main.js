// Machines: Herdr's other machines and whether each is connected. A machine that needs a login gets
// a Log in button and, once each time it starts needing one, a toast whose click does the same.
// Logging in opens a tab (the `login` script): herdr-core's own ssh has no terminal, so it can't
// ask for a password or start a browser (SSO) login; that tab can, then has hc reconnect at once.
//
// "On your other machines" lists the machines your machines have added that this computer hasn't
// (hc can't reach a machine of a machine). Add here adds one as <machine>-<name>, reached through
// that machine with herdr-through: its own connection there, then that machine's command for it.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, home, appHome, readTextFile, writeTextFile, notify, theme, checking, nextCommand } from "herdr";

const LOGIN = () => `${appHome()}/mods/machines/login`;
const THROUGH = () => `${home()}/.local/bin/herdr-through`;
const POLL_MS = 10_000;
const SCAN_MS = 60_000; // asking every machine for its machines costs a round trip each
const NAME = /^[\w.-]+$/; // machine names go into the via line
const UP = ["connected", "connecting"];

export default class Machines extends View {
  init(_props, cx) {
    this.ms = [];
    this.msg = "loading…";
    this.warned = new Set(); // machines toasted since they last connected
    this.opening = new Set();
    this.nested = []; // `hc machine ls` entries of other machines, plus `through`: the machine that has it
    this.adding = new Set();
    this.scanned = 0;
    if (checking()) return;
    cx.timer.every(POLL_MS, (cx) => this.poll(cx));
    this.poll(cx);
    // The toast's click: "machines.login" logs in to every machine it warned about.
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === "login") for (const m of this.ms) if (this.warned.has(m.name)) this.login(m, cx);
      }
    });
  }

  poll(cx) {
    cx.spawn(async (cx) => {
      const r = await exec("hc", ["machine", "ls", "--json"], { timeout: 20_000 });
      try {
        this.ms = JSON.parse(r.stdout).machines ?? [];
        this.msg = "";
      } catch {
        this.msg = `can't list machines: ${(r.stderr || r.stdout).trim().split("\n").pop()}`;
      }
      if (Date.now() - this.scanned > SCAN_MS) {
        this.scanned = Date.now();
        await this.scan();
      }
      for (const m of this.ms) {
        if (UP.includes(m.state)) this.warned.delete(m.name);
        else if (m.state === "needs_login" && !this.warned.has(m.name)) {
          this.warned.add(m.name);
          notify({ title: `${m.name} needs a login`, body: "Click to log in. Herdr reconnects once you have.",
            level: "warning", action: { name: "machines.login" } });
        }
      }
      cx.notify();
    });
  }

  // The machines each connected machine has added, minus this computer and what's here already
  // (same core id: a container reached from two computers is one machine).
  async scan() {
    const own = JSON.parse((await readTextFile(`${home()}/.local/state/herdr-core/default/core.json`)) ?? "{}").id;
    const here = new Set([own, ...this.ms.map((m) => m.id)]);
    const lists = await Promise.all(this.ms.filter((m) => m.state === "connected" && NAME.test(m.name)).map((m) =>
      exec("hc", ["machine", "ls", "--json"], { on: m.name, timeout: 20_000 })
        .then((r) => (JSON.parse(r.stdout).machines ?? []).map((n) => ({ ...n, through: m.name })), () => [])
        .catch(() => [])));
    const seen = new Set();
    this.nested = lists.flat().filter((n) => n.id && !here.has(n.id) && !seen.has(n.id) && seen.add(n.id) && NAME.test(n.name));
  }

  // Adds machine n of machine n.through here, as <through>-<name>, reached through it.
  add(n, cx) {
    if (this.adding.has(n.id)) return;
    this.adding.add(n.id);
    cx.notify();
    cx.spawn(async (cx) => {
      const name = `${n.through}-${n.name}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 32);
      let err = /^[\w./-]+$/.test(THROUGH()) ? null : `unsupported home folder: ${home()}`;
      if (!err) err = await this.installThrough();
      if (!err) {
        // herdr-through asks n.through how it reaches n on every connection, so it never goes stale.
        const r = await exec("hc", ["machine", "add", "--via", `${THROUGH()} ${n.through} --name ${n.name}`, "--name", name, "--json"],
          { timeout: 180_000 });
        if (r.code !== 0) err = (() => { try { return JSON.parse(r.stdout).error.message; } catch { return r.stderr.trim() || "add failed"; } })();
      }
      notify(err ? { title: `Can't add ${n.name}`, body: err, level: "error" }
        : { title: `${name} added`, body: `${n.name}, reached through ${n.through}`, level: "success" });
      this.adding.delete(n.id);
      this.scanned = 0;
      this.poll(cx);
    });
  }

  // ~/.local/bin/herdr-through from this mod's folder, when it differs. Returns an error or null.
  async installThrough() {
    const script = await readTextFile(`${appHome()}/mods/machines/herdr-through`);
    if (script == null) return `herdr-through is missing from ${appHome()}/mods/machines`;
    const have = await readTextFile(THROUGH());
    if (have === script) return null;
    await exec("mkdir", ["-p", `${home()}/.local/bin`]);
    await writeTextFile(THROUGH(), script, have);
    await exec("chmod", ["755", THROUGH()]);
    return null;
  }

  login(m, cx) {
    if (this.opening.has(m.name)) return;
    this.opening.add(m.name);
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("python3", [LOGIN(), m.name], { timeout: 60_000 });
      if (r.code !== 0) notify({ title: `Can't log in to ${m.name}`, body: (r.stderr || r.stdout).trim(), level: "error" });
      this.opening.delete(m.name);
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const row = (m) => {
      const up = m.state === "connected";
      const dot = up ? t.done : m.state === "connecting" ? t.working : t.blocked;
      const label = this.opening.has(m.name) ? "Opening…" : m.state === "needs_login" ? "Log in" : "Reconnect";
      return h_flex().id(`m-${m.name}`).gap(8).items_center().px(10).py(6).rounded(6).bg(t.surface).border(1).border_color(t.border)
        .child(div().size(8).rounded(4).flex_none().bg(dot))
        .child(v_flex().flex_1().min_w(0)
          .child(div().font_semibold().text_color(t.foreground).truncate().child(m.name))
          .child(div().text_color(t.dim).truncate().child(`${m.state.replace("_", " ")} · ${m.via ? "via command" : m.target}`)))
        .when(!UP.includes(m.state), (el) => el.child(div().id(`m-login-${m.name}`).flex_none().px(10).py(3).rounded(5)
          .border(1).border_color(t.border).text_color(t.foreground).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.login(m, cx)).child(label)));
    };
    return v_flex().size_full().p(12).gap(8).bg(t.background).text_size(13).text_color(t.muted)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Machines"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.blocked).child(this.msg)))
      .when(!this.ms.length && !this.msg, (el) => el.child(div().text_color(t.dim).child("No other machines. Add one with hc machine add.")))
      .children(this.ms.map(row))
      .when(this.nested.length > 0, (el) => el
        .child(div().pt(6).font_semibold().text_color(t.foreground).child("On your other machines"))
        .children(this.nested.map((n) => h_flex().id(`m-nested-${n.id}`).gap(8).items_center().px(10).py(6).rounded(6)
          .border(1).border_color(t.border)
          .child(v_flex().flex_1().min_w(0)
            .child(div().font_semibold().text_color(t.foreground).truncate().child(n.name))
            .child(div().text_color(t.dim).truncate().child(`on ${n.through} · ${(n.state ?? "").replace("_", " ")}`)))
          .child(div().id(`m-add-${n.id}`).flex_none().px(10).py(3).rounded(5).border(1).border_color(t.border)
            .text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.add(n, cx)).child(this.adding.has(n.id) ? "Adding…" : "Add here")))))
      .child(div().text_size(11).text_color(t.dim).child(
        "Log in opens a tab where ssh can ask for your password or open the browser, then reconnects."));
  }
}
