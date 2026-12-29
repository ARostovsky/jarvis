# Jarvis: Telegram bridge

This file is the one place for everything about the Telegram bridge that you need as a user (off by default, turned on with `JARVIS_TELEGRAM`): what it does, how to set it up, every setting, how it behaves, what it protects and where it stops. For the design, invariants and code map see [Telegram bridge](ARCHITECTURE.md#telegram-bridge) in the technical documentation.

Contents:

- [See it in action](#see-it-in-action)
- [What it does](#what-it-does)
- [Setup](#setup)
- [Configuration](#configuration)
- [Behavior](#behavior)
- [Security](#security)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)

## See it in action

Your phone is a second window to Jarvis: one topic per workspace, replies as chat messages.

![A chat in a workspace topic: a task, the 👀 reaction, and Jarvis's replies](screenshots/telegram/chat.gif)

1. **One topic per workspace.** The bridge makes a topic for every workspace in your private group.

![The group with a topic for each workspace](screenshots/telegram/01-topics.png)

2. **`/help` in General** lists the topics.

![The /help answer in the General topic](screenshots/telegram/02-help.png)

3. **Write a task in a topic.** 👀 means Jarvis got it. Jarvis answers in the same topic.

![A task, the 👀 reaction and Jarvis's answer](screenshots/telegram/03-task.png)

4. **The same moment in the web UI.** The agents that Jarvis started appear on the map; the message from the phone is in the log like a typed one.

![The web UI while the agents work on the task from the phone](screenshots/telegram/04-jarvis-web-ui.png)

5. **Ask for status.** Jarvis answers with formatted text.

![A status question and its answer](screenshots/telegram/05-status.png)

6. **The report arrives on its own.** Bold, lists and code are shown formatted.

![The final report in the topic](screenshots/telegram/06-report.png)

*Jarvis has no Telegram window of its own, so the chat pictures are a mock Telegram client drawing the messages that the real bridge sent (real Jarvis, scripted agents, fake Telegram server, no API). The texts, order and formatting are the bridge's own; avatars, clock times and the typing indicator are made up. The web UI picture is a real screenshot.*

## What it does

Talk to Jarvis from your phone. The bridge is a separate process (`npm run telegram`, or started by Jarvis with `JARVIS_TELEGRAM=1`) that connects a private Telegram group to your local Jarvis:

- Every workspace gets its own **topic** in a private forum supergroup (a group with Topics enabled).
- Jarvis's replies (the text of the arbiter) go to the topic of their workspace.
- What you write in a topic goes to that workspace's Jarvis, as if you typed it in the web UI.
- A 👀 on your message means: the bridge delivered it to Jarvis. It does not mean that the arbiter read or answered it.
- Permission prompts (ALLOW / DENY) stay in the web UI, and so do alerts and the cost lines.
- The **General** topic is a small control desk (see [General topic](#general-topic)): `/help` lists the topics, `/status` shows the workspaces and the Claude status, and `/new` (or a plain sentence) creates a workspace.

The bridge talks to Jarvis only through its HTTP API on loopback and to Telegram only outbound. It opens no port, and the Jarvis server does not know it exists.

## Setup

You need a Telegram account and a running Jarvis.

1. **Create the bot.** In Telegram, talk to [@BotFather](https://t.me/BotFather), send `/newbot` and follow the questions. Copy the token it gives you.

2. **Create the group.**

   - Make a new private group, open its settings and enable **Topics** first, then add the bot.
   - Turning Topics on changes the group id (the group becomes a supergroup), so an id found before that is dead.
   - Make the bot an admin with the **Manage Topics** right (the bridge makes the topics). An admin bot sees all messages of the group.
   - A bot that is not an admin sees only commands and replies to it, unless you turn privacy mode off with `/setprivacy` in @BotFather (then remove the bot from the group and add it again). Without that, `--pair` waits forever on plain text.
   - Add nobody else.

3. **Fill in the created file.** Jarvis stores the settings outside the repo, in the Jarvis config folder (`$XDG_CONFIG_HOME/jarvis/telegram.json`, else `~/.config/jarvis/telegram.json`), and creates the file with the example defaults on its first start, with mode `600` (it holds the bot token; keep it private). Open it and put the token in it:

   ```json
   {
     "version": 1,
     "botToken": "<the token>",
     "allowedUser": 0,
     "chatId": 0,
     "backfill": 10
   }
   ```

   The bridge does not check the file mode; the created file is `600`, and that is how to keep it.

4. **Find the ids.** Run `npm run telegram -- --pair`. It waits for one message the bot sees: write a message in the group (any topic).

   - If several messages wait, it takes the newest one, a message from a supergroup first.
   - It prints the chat id, the chat type and title, and your sender id with name and username. It forwards nothing and exits.
   - It warns if the chat is not a supergroup or Topics is off in it (turn Topics on, write again and run `--pair` again), if you wrote in a private chat with the bot (write in the group instead), or if you wrote as an anonymous admin (turn off "remain anonymous" and write again).

5. **Add the ids** to the same file, as `"chatId": <chat id>` and `"allowedUser": <sender id>`. Without both the bridge does not start.

6. **Start it.** Either run `npm run telegram` next to a running Jarvis (stop it with Ctrl-C), or let Jarvis start it (see [Start with Jarvis](#start-with-jarvis)).

### Start with Jarvis

Jarvis starts the bridge itself when you ask for it, like voice input:

- Set `JARVIS_TELEGRAM=1` in the environment or as a line in the Jarvis env file (`~/.config/jarvis/env`). `1` turns it on, like `JARVIS_VOICE`; `0` or unset turns it off.
- Any other value is reported in the log and ignored, and the next source decides: shell, then env file, then off. A variable in the shell wins over the file, so `JARVIS_TELEGRAM=0` switches it off even when the file says `1`.
- `JARVIS_TELEGRAM` in the env file applies to every Jarvis instance started with that file. A second instance on another `PORT` or data dir starts its own bridge, and that bridge talks to its own Jarvis via `PORT`.
- `jarvis start` and `jarvis restart` print one status line when they start the server, for example `telegram bridge: enabled (shell)` or `telegram bridge: disabled (default)`. A value that is not `1` or `0` is reported there too and ignored. A server that is already running is not touched and prints no such line.
- The bridge runs as a child process with the same settings as `npm run telegram` (`telegram.json`) and stops when Jarvis stops. Its log lines appear in the Jarvis log with the prefix `telegram:`.
- If it cannot start (no token or ids, 401, wrong group), Jarvis logs one line with the reason and keeps running; the bridge is not restarted. When the reason is the config file (still the created defaults, deleted or corrupted), `jarvis start` also prints that line on the terminal, right after the status lines; it names the file, what is missing and the file's full path.
- If a bridge already runs on the same data dir, Jarvis tries again 3 times, 2 s apart, and then logs that and starts no second one. After `jarvis restart` the old bridge can still hold its lock for a few seconds.

The first start makes a topic for each workspace. Write in a topic and look for the 👀.

## Configuration

All settings of the bridge live in one JSON file: `telegram.json` in the Jarvis config folder (`$XDG_CONFIG_HOME/jarvis/telegram.json`, else `~/.config/jarvis/telegram.json`). Jarvis creates it with the defaults of `templates/telegram/telegram.example.json` when it is missing; fill it in, the bridge reads it at start. A file that was deleted or corrupted after that stops the start with one line that says where the example is. A key that is not known, or a value of the wrong kind, stops the start with one line that names the key; so does a file that is not filled in (the example token text, `0` ids), with one line that names the file and its full path.

| Key | Default | What it does |
| --- | --- | --- |
| `version` | none, required | Format version of the file. The bridge reads `1`. |
| `botToken` | none, required | Token from @BotFather. Never logged. |
| `allowedUser` | none, required (not for `--pair`) | Your numeric Telegram user id. Only this user is obeyed. |
| `chatId` | none, required (not for `--pair`) | Numeric id of the group, usually negative. Only this chat is served. |
| `backfill` | `10` | How many of the last messages of a workspace the bridge sends when it sees that workspace for the first time: a number, `0` for none, or `"all"` for the whole history. Anything else stops the start. |
| `jarvisUrl` | `http://127.0.0.1:7777` | Where Jarvis listens. Must be `127.0.0.1`, `localhost` or `[::1]`; set it when Jarvis runs on another `PORT`. When Jarvis starts the bridge itself, the bridge talks to that Jarvis whatever this says. |
| `apiBase` | `https://api.telegram.org` | Tests only: points the bridge at a fake Telegram. Must be https, or loopback. |
| `stateFile` | `$XDG_DATA_HOME/jarvis/telegram-bridge.json` | Tests only: another state file (the lock is `<state file>.lock`). |

The on/off switch `JARVIS_TELEGRAM` stays an environment variable (read by Jarvis, not by the bridge): `1` makes Jarvis start the bridge; `0` or unset does not; any other value is reported in the log and ignored, and the next source decides (shell, then env file, then off). `XDG_DATA_HOME` (`~/.local/share` by default) still decides where the state file and its lock live.

## Behavior

**Topics.** A topic is made for each workspace the bridge sees, named like the workspace (at most 128 characters).

- The bridge checks the list of workspaces every 10 s, so a new workspace gets its topic within that time.
- The topic ids are kept in the state file, so a restart reuses the topics and never makes a second one. A renamed workspace keeps its topic name.
- If you delete a topic in Telegram, the bridge notices at the next send: it forgets the topic and makes a new one at the next check.
- When you archive a workspace, its topic is deleted at once. Archiving itself is never held up.
- If the bridge was down at that moment, the check of the list (every 10 s) does it after the start.
- Telegram refusing the delete for good (error 400 or 403, for example a missing right) closes the topic instead. A rate limit, a network error or a server error is retried as a delete. On that fallback the log names the admin rights the bot lacks (`can_manage_topics`, `can_delete_messages`).
- A topic that cannot be removed is kept in the state file and retried with growing waits (up to 10 minutes), also after a restart, until Telegram accepts it or says the topic is gone. Each kind of error (by code) is logged once; later retries are silent.
- A workspace that is deleted (missing from the list for 3 checks in a row) is handled like an archived one: its topic is removed.
- At every start the bridge compares the topics in its state file with the workspace list and removes the topics of every workspace that is not active. An answer without a workspace list, or an empty list while topics are stored, removes nothing at once.
- Topics that were made before the bridge kept this state cannot be found: Telegram has no call to list topics, so remove those by hand.

**What goes to Telegram.** Only the text of the arbiter. Agent-finished notices and other service lines are not sent.

- Texts of one workspace that come within 1.5 s are merged into one message.
- Markdown is shown formatted: **bold**, *italic* or _italic_, ~~strikethrough~~, `code`, fenced code blocks, links (http, https and tg only), headings (as bold), `-` and `*` lists (as •), quotes and tables (as a monospace block).
- Markers without a partner stay as typed, and nothing inside code is changed.
- Long text is split on line breaks at about 3500 characters. A code block cut by the split is closed and opened again in the next message.
- If Telegram refuses the formatting of a message, that message is sent again as plain text with the Markdown as written.
- What you typed yourself, in Telegram or in the web UI, is never repeated in the topic.

**What comes from Telegram.** A text message in a topic goes to the Jarvis of that workspace. After Jarvis accepted it, the bridge puts 👀 on the message. If Jarvis did not accept it, the topic gets "Jarvis did not take the message." and there is no 👀.

Messages that are not text (photos, voice, files), edited messages and messages in an unknown topic are ignored. The General topic answers only what is listed in [General topic](#general-topic); text that is not a command or a create request gets the usage line.

**The 👀 reaction.** It is a separate cheap call, not part of the send queue, and it never delays the message to Jarvis. Reactions go one after another; if more than 20 wait, new ones are skipped. A reaction that fails (for example, the group does not allow 👀 as a reaction) is logged once per kind of error and never retried; the message still reached Jarvis.

**Catch-up.** The bridge keeps for each workspace the time of the last event it handled, in the state file. After a restart or a lost connection it sends what was written meanwhile, in order and without repeating anything. The position is saved before the text is queued, so a crash can lose a message but never sends one twice.

**First run and new workspaces.** A workspace the bridge has not seen before gets only its last `backfill` messages (default 10; the count is of what would be sent, not of everything in the log), merged into one text. `"all"` sends the whole history.

**Send queue.** One queue serves the whole group and sends one message every 3 s, because Telegram allows about 20 messages a minute in a group.

- Live text always goes first. The history of a new workspace is sent only when no live text waits, so a large `all` backfill arrives slowly (minutes or hours) and does not hold back the live replies of other workspaces.
- The live text of the workspace that still has history waiting goes after that history, so its topic stays in order.
- Within each of the two, the workspaces take turns, so one noisy workspace does not hold back the others.
- A send that fails with a rate limit (429), a network error or a server error (5xx) is tried again, waiting what Telegram asks, or 1 s, 2 s, 4 s and so on (at most 15 s).
- A part that still fails after 60 s is dropped, and `send failed` is logged.

**Stopping.** Ctrl-C or SIGTERM sends the text that still waits (for at most 5 s), then exits.

**Errors from Telegram.**

- A wrong token (401) ends the bridge at once with an error.
- A 409 means another program polls the same bot (or a webhook is set). After a quick restart Telegram still holds the old connection for up to about 50 s, so the bridge waits and retries; only a 409 that lasts 90 s ends it.
- At start the bridge also exits when the group is not a forum (Topics is off) and when another copy of the bridge already runs on the same data dir.

**General topic.** Everything here is answered in General (the topic without a name), only to `allowedUser`:

- `/help` lists the topics and the commands.
- At start the bridge sets the `/` menu of the group to `/help`, `/status` and `/new` (`setMyCommands`, scope: this chat). Telegram has no menu per topic, so the menu shows in workspace topics too, where `/status` still goes to that workspace's Jarvis. If Telegram refuses it, one warning is logged and the bridge runs without the menu.
- `/status` is answered at most 10 times a minute. It lists every workspace with its state (`running N`, `waiting N` for permission prompts, or `idle`) and its cost so far, the total, and what Jarvis's health state says about Claude (level, description, up to 3 incidents). It is the same health state the status dot of the web UI shows: no other provider is asked, and the bridge holds no Claude credential. A part that cannot be read is shown as `unavailable`.
- `/new <name> project=<path> notes=<path>` creates a workspace. `project` and `notes` are optional; quotes are allowed around a value (`/new "My blog" notes="/home/me/a b"`). Its topic appears within one sync (10 s).
- A plain sentence such as "make a workspace Shop for /home/me/shop with notes in /home/me/notes" is read by one small Claude model (Haiku, no tools, one turn, billed to your Claude login like any run). The model only extracts name, project and notes; what it returns is checked exactly like `/new`, and it can do nothing else.
- A plain sentence is read beside everything else, so other topics keep working while it waits for the model. Its answer is sent as a reply to your message, so a late answer is clearly tied to it. At most 10 plain sentences are read by the model a minute.
- Text that is not a request to create a workspace gets the usage line.
- At most 5 workspaces are created a minute.
- Nothing else is possible from Telegram: no archive, delete, permission answers or settings.

Rules for creation:

- Paths must be absolute, without `..`, and inside your home folder; symlinks are resolved first. A leading `~` or `~/` means your home folder.
- The project must be an existing folder. Notes may be a folder that does not exist yet.
- Notes and project must differ, and the notes folder must not contain the project.
- The name is 1 to 64 characters, without control characters, and must not belong to another workspace (case ignored, archived ones count). Names with control, format (invisible, direction), line or paragraph separator characters and Hangul fillers are refused.
- Jarvis itself only checks that the project exists, that notes and project differ, and that notes is not the home folder or a parent of it; its reason is shown when it refuses.
- If Jarvis does not answer in time, the reply says the result is unknown: check `/status`, the workspace may exist.

## Security

Whoever can write to the bot can make Jarvis run commands. The allowlist is the whole protection:

- A message is obeyed only when it comes from `allowedUser` in the chat `chatId`. Anything else is dropped without an answer.
- Messages sent as an anonymous admin (sent in the name of the group), forwarded messages and messages sent through an inline bot are ignored, even from you: they carry text you did not write.
- The bridge refuses to start without both ids.
- From General the bridge can create workspaces (and so a folder, a notes git repository and a registry entry), nothing more.
- The paths are checked in the bridge (absolute, no `..`, inside the home folder, symlinks resolved). Jarvis adds only its basic checks (project exists, notes differ from project, notes not the home folder or a parent).
- Creation is rate limited, and the model that reads plain sentences has no tools and its answer is only data.
- Keep the group private, with only the bot and you as members: every member reads all that Jarvis writes there, including the `/help` list of your workspaces.
- The token is a secret. Keep it outside the repo, in a file only you can read. Every log line and error is cleaned of it before it is printed.
- `jarvisUrl` must be on loopback, and the Telegram address must be https. Otherwise the bridge does not start.
- The state file (topic ids, update position, position per workspace) has mode `0600`. The lock file holds only the process id, with the default file mode.

## Limits

- One user, one group, text only: no voice, files or buttons.
- A plain sentence in General costs one small model call, and the model can misread it: the reply names what was created, and a wrong workspace is archived in the web UI.
- What waits in the send queue is lost when the bridge crashes or is killed, and when a stop runs out of its 5 s; most of all the rest of a long backfill. It is never sent twice, because its position was saved before it was queued.
- An event whose time is older than the saved position (the clock of the machine went backwards) is not sent.
- Telegram limits a message to 4096 characters (longer text is split) and a group to about 20 messages a minute (the 3 s gap keeps the bridge below it). Many messages in a short time therefore arrive slowly.
- What you type in the web UI is not shown in Telegram.
- Telegram sees all that Jarvis writes in the group: do not use it for text that must not leave your machine.

## Troubleshooting

- **The bridge exits with `getUpdates: 401` (or `getChat: 401`).** The token is wrong or revoked. Check `botToken` in `telegram.json`, or get a new one from @BotFather.
- **The bridge exits with `getUpdates: 409 ...`.** Another program polls the same bot or a webhook is set. Stop the other program, or remove the webhook, then start again.
- **`another telegram bridge is running (pid N)`.** A second copy cannot run on the same data dir. Stop the first one. A lock of a dead process is taken over by itself.
- **`... is not a forum supergroup`.** Enable **Topics** in the group settings.
- **`chatId is the id of a group that was upgraded to a supergroup`.** You took the id before turning Topics on. Run `npm run telegram -- --pair` again, write in the group and set the new `chatId`.
- **`allowedUser is not set` / `chatId is not set`.** Run `npm run telegram -- --pair` and set both ids in `telegram.json`.
- **`botToken is not filled in`.** The file still has the created example text. Put the token from @BotFather in the file the line names.
- **`--pair` waits forever.** The bot does not see plain text: make it an admin of the group, or turn privacy mode off with `/setprivacy` in @BotFather and add the bot again (see Setup).
- **Nothing arrives in Telegram.** Check that Jarvis runs and `jarvisUrl` points at it (the log says `events <workspace>: ...` when it cannot connect). Only the arbiter's text is sent (no agent-finished notices), and only what is newer than the last one sent. A new workspace sends its last `backfill` messages; `"backfill": 0` sends no history.
- **My message gets no reaction and no answer.** It was not accepted. Check that it is text, written in a topic (not General) by `allowedUser` in the chat `chatId`, and not forwarded or sent as an anonymous admin. Make the bot an admin of the group.
- **A topic is missing.** The bridge makes it within 10 s and needs the **Manage Topics** right; the log says `topic for <workspace>: ...` when it fails. A workspace that was archived or deleted loses its topic entry; when it comes back, it gets a new topic.
