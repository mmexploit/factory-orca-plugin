# Factory for Orca

A board where you describe work, your own coding agents do it, and you approve each important step. Agents write the spec, the code and a review; people approve the start, the spec and the merge. Agents never merge or deploy.

Use it alone, with a board on your own computer, or with your team on one shared board. Either way your agents run in your own Orca, with your own subscriptions.

![The board](images/screen-1.jpg)

## Install

```bash
orca plugin install mmexploit/factory-orca-plugin
```

Orca lists the access the plugin gets and prints the command that approves it.

## Needs

- Orca 1.4.259 or newer
- GitHub's command line, signed in (`gh auth login`)
- Claude Code, signed in. It sorts new cards. A card's work can go to any agent Orca finds
- A project in Orca that comes from GitHub

## Start

Click **Factory** in Orca's status bar.

- **On my own:** choose your projects. Each gets a board.
- **With my team:** paste the code from your team's board (in the browser: the menu under the board's name, **Connect Orca…**). Then choose what this computer works on. Leave everything out to only look at the board.

For each project you can set a command that must pass before a pull request is opened, and one that starts the app for a preview. They are suggested from `package.json`. Change all this later in the menu under the board's name, **Work on this computer…**

## What it does on your computer

- Nothing works on cards until you choose a project. Then the work goes on while Orca runs and the plugin is on, also with the board's tab closed.
- Each card gets a worktree of its own, and its agents run in Orca's terminals. **They run with your user account.** Claude and Codex are started with limited access; other agents work as they are set up in Orca.
- Commands come from what you set here. A board cannot name one to run.
- It keeps its data in `~/.factory-board`: your own board in `solo`, the work under way in `runner`, and an empty file that Orca opens as the board. The connection code is in Orca's encrypted storage.
- It talks to the board, and to GitHub through `git` and `gh`. Your own board only listens on this computer. It hears about merges when Orca starts and when you click **Factory**.
- With a team, the board gets each step's prompt and result, notes, the last lines of what an agent is doing, and the names of your agents and models. Code only goes to GitHub, though those lines can quote it. Agent logins never leave.

**Disconnect from Orca**, in the same menu, ends the connection and the work. Your own board keeps its cards for the next time.

## Alerts

Orca tells you when a card waits for you: a question, an approval, work to review, or a subscription that is used up. What waited before you connected only shows as a number in the status bar. More than three new things at once are one notification.

## Where the code comes from

`lib/` is the factory's TypeScript with only the types removed, so it reads as it was written. It needs no packages.

The board's page began as [Kanvas](https://github.com/XMihura/Kanvas) (`board/LICENSE`), parts of its look follow Orca (`board/LICENSE-orca`), and some prompts in `lib/workflow.json` build on Matt Pocock's skills (`lib/LICENSE-skills`). All are under the MIT licence.
