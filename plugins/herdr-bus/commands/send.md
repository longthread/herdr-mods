---
description: Message the agent in another Herdr terminal through herdr-bus
argument-hint: "<t7|name|machine/t7> <message>"
---
Send this through herdr-bus: $ARGUMENTS

The first word is the address and the rest is the message. Run
`"${CLAUDE_PLUGIN_ROOT}/scripts/send" <address> "<message>"`, quoting the message for the shell
exactly as given. Report "delivered to <address>", or the reason it wasn't delivered, in one line.
