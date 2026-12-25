# w3bs desktop runner

Works a SubmitFleet campaign's assisted submissions with an agent on a w3bs desktop, unattended:
for each submission it opens Chrome (its own `sf-chrome` profile) on the directory's submit page,
has Claude Code fill the form through the `w3bs-desktop` MCP using only the approved copy kit,
saves a screenshot as evidence, and marks the result in SubmitFleet.

When a directory needs an account it signs up with the runner identity (default
`riotcoder@profullstack.com` / `riotcoder`, a generated password per site kept 0600 in
`~/.config/submitfleet-runner/credentials.json`) and finishes the email verification itself by
reading that mailbox with `sf-inbox.mjs` (the `mail` CLI). Turn that off with `--no-accounts`.

It still stops for a person, and never works around: CAPTCHA / human checks, payment, SSO that
would need a password typed, and any required fact not in the kit. Those stay in the campaign queue
as needs-a-person, with the reason in `report-<campaign>.jsonl`.

## Where it drives

- `--host <ssh host>`: a real desktop (Linux KDE/GNOME or macOS) running the Agentic Desktop Layer
  with agent access enabled and "always allow" on. The runner runs anywhere with ssh to it (dev2),
  tunnels the broker's MCP (`127.0.0.1:7801` there) to `--mcp-port` here (default 17801) behind a
  small proxy that rewrites Host to `127.0.0.1:7801` (the broker 403s any other Host), and starts
  Chrome in the logged-in session. Only its own profile is ever closed.
- no `--host`: the w3bs-desktop container on this machine (`w3bs fleet desktop start`), via `./dx`.

Several desktops can share one campaign: run one runner per host with `--shard 1/3`, `2/3`, `3/3`
and a distinct `--mcp-port`; they share the state file and skip what another took.

## TronBrowser lanes (the default way to run)

`--tron <session>` needs no desktop: the agent fills forms with `tron agent mcp` in a TronBrowser of its own
on this machine, reading the page rather than a picture of it. Measured 2026-12-25: about 70 seconds and
$0.16 a directory, against $0.30 to $0.45 on a desktop. On Ubuntu run `tron agent doctor` first; the engine
needs its AppArmor profile (`install.sh | sh -s -- ensure-engine`).

The agent reads strangers' pages next to our keys, so it gets the browser tools and the inbox command only,
no script, screenshot or file tools, none of the owner's Claude settings, and an empty folder. Uploads are
held to `~/submitfleet-runner/logos/` (`<product>.png`, `<product>-screenshot.png`) by `upload-guard.mjs`.

`lanes.mjs` works the campaigns in `~/.config/submitfleet-runner/lanes.txt`, in order, for good:

```sh
cp *.mjs ~/submitfleet-runner/tron/ && cp submitfleet-lane@.service ~/.config/systemd/user/
systemctl --user enable --now submitfleet-lane@1 submitfleet-lane@2 submitfleet-lane@3
tail -f ~/submitfleet-runner/lane-*.log
```

## Setup

```sh
mkdir -p ~/.config/submitfleet-runner && chmod 700 ~/.config/submitfleet-runner
# 0600 files, never on a command line:
#   submitfleet.key   an owner API key for the campaign's workspace
#   <host>.token      the desktop agent token from that host:
#                       w3bs desktop agents add submitfleet
#                       w3bs desktop agents update --policy broad submitfleet
#                       cat ~/.config/w3bs/desktop/tokens/submitfleet.token
#   anthropic.key     optional; without it `claude` uses its own login
# The runner mailbox must be a `mail accounts` entry (SF_INBOX_ACCOUNT, default riotcoder).
```

## Run

```sh
node runners/w3bs-desktop/run.mjs --campaign cmp_... --host wiley --limit 25 --budget 25 [--shard 1/2] [--dry-run]
```

State (what was attempted, and spend) is kept per campaign in `~/submitfleet-runner/state-<campaign>.json`,
so re-running continues where it stopped; evidence PNGs go to `~/submitfleet-runner/evidence/`.

## Hands-off: the watcher

`watch.mjs` keeps every running campaign moving with nobody starting it. Every 10 minutes it lists
the workspace's campaigns and, newest first, runs one runner shard per desktop host on any campaign
with unattempted submissions, one campaign at a time. It waits while any other runner is active
(one desktop takes one agent). Per-campaign extra facts: `~/.config/submitfleet-runner/facts-<campaign>.json`.

On dev2 it runs as a user service (`submitfleet-watch.service` here; the runner files live in
`~/submitfleet-runner/bin/`):

```sh
cp submitfleet-watch.service ~/.config/systemd/user/ && systemctl --user enable --now submitfleet-watch
tail -f ~/submitfleet-runner/watch.log
```

## History

- 2026-10-15, dev3 container, hdtilt.com, 25 directories, $1.70: 0 submitted, 24 stopped for a
  person (14 account required, 4 CAPTCHA, 6 missing facts). That led to account sign-up, the inbox
  tool and filled-in product facts.
- 2026-12-14: host mode (dev3 is gone), unattended sign-up + email verification, shards.
