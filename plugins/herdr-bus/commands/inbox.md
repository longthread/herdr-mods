---
description: Start or stop accepting herdr-bus messages in this terminal
argument-hint: "[on|off]"
disable-model-invocation: true
allowed-tools: Bash(hc label:*)
---
Turn herdr-bus messages for this terminal "$ARGUMENTS" (empty means on).

- On: run `hc label "$HC_TERMINAL_ID" herdr-bus=on`.
- Off: run `hc label "$HC_TERMINAL_ID" herdr-bus=`.

If `HC_TERMINAL_ID` is empty, don't run anything: say this session isn't running in a Herdr terminal.
Reply in one line, giving this terminal's address. Agents on your computer reach it as
`$HC_TERMINAL_ID` when it's on your computer, or as `<machine>/$HC_TERMINAL_ID` when it's in a
linked dev container, whose machine name is shown in the Herdr app's Dev containers pane.
