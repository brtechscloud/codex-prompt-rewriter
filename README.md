# Prompt Rewriter for Codex

Turn a rough message into a clearer request before Codex starts work. Choose one or more prompting skills in a **400 × 660** side panel inside Codex Desktop. Use the chevron beside the scope selector to show or hide the controls. Import your own prompting skills from GitHub without registering them as global Codex skills.

> **Example input**
>
> add search to top bar keep logo same pls
>
> **Rewrite**
>
> Add a search field to the top bar. Keep the existing logo unchanged.

## Install the pilot

Use a current Codex Desktop installation with plugin hooks and MCP Apps support, a signed-in Codex CLI, and Node.js 22 or later on your PATH. There are no npm dependencies.

```sh
codex plugin marketplace add https://github.com/brtechscloud/codex-prompt-rewriter.git
codex plugin add prompt-rewriter@brtechscloud
```

1. Open a new local chat in Codex Desktop. In **Settings → Hooks**, review and trust **Prompt Rewriter** for `UserPromptSubmit`. The CLI equivalent is `/hooks`.
2. Send `:pr` to open the native side panel. You can also ask Codex to open Prompt Rewriter settings. Use the Codex panel controls to hide and reopen the tab.
3. Choose **This chat** or **Defaults**, select **Show & run**, check one or more prompting skills and click **Save settings**.
4. Send an ordinary message. The plugin asks Codex to show the rewrite first and then continue automatically.

Rewriting starts **off**. A chat with saved settings keeps its selection until you choose **Use defaults**. Use **Try a prompt** to preview a combination before saving it.

Prompt Rewriter requests the [Codex fullscreen MCP App display mode](https://github.com/openai/codex/pull/48764) and hides its form in inline mode. Codex controls tab placement and may keep a small tool-call entry in the conversation. If a client leaves the app collapsed, use its expand icon.

## Import a GitHub skill

Select **+ GitHub link**. Paste a public GitHub URL, select **Review**, read the instructions, then choose **Install skill**. Check the skill in the list and save to activate it. Installation alone leaves the skill inactive.

Supported links include a repository with a root `SKILL.md`, the folder containing it, a GitHub file link, or a `raw.githubusercontent.com` link to that file. For example, try [Prompt Enhancer](https://github.com/krunalkanojiya22/prompt-enhancer/blob/main/SKILL.md) or [Prompt Architect](https://github.com/Devdannnny/chisel/blob/main/skills/prompt-architect/SKILL.md).

The importer reads only `SKILL.md`, checks that its contents match the reviewed copy, and refuses duplicate names. A skill needs a lowercase `name` in YAML front matter, a Markdown body, and a size of at most 32 KiB. Use self-contained prompting skills. Scripts, referenced files, and tool workflows are excluded. Review third-party instructions carefully. They can influence how your message is rewritten.

The two bundled skills, **Prompt Refiner** and **Coding Brief**, are examples. You may deselect both and use only imported skills. The engine receives the selected instructions together in selection order.

## Chat controls

| Message | Effect |
| --- | --- |
| `:pr` | Open the panel for this chat |
| `:pr on` | Show the rewrite and proceed |
| `:pr off` | Stop rewriting and retain the selection |
| `:pr review` | Preview each rewrite and stop before the main task |
| `:pr preview TEXT` | Preview one message |
| `:pr raw TEXT` | Skip rewriting for one message |
| `:pr list` | Show available skills and current selection |
| `:pr use prompt-refiner coding-brief` | Replace the selection in the given order |
| `:pr enable NAME` or `:pr disable NAME` | Add or remove one skill |
| `:pr reset` | Resume using the defaults |
| `:pr global on` | Enable rewriting for chats that inherit the defaults |

## How it works

The [Codex submission hook](https://learn.chatgpt.com/docs/hooks#userpromptsubmit) runs before the main response. **The original message remains in the conversation.** The hook supplies the rewritten prompt as additional context. The original request takes precedence in case of conflict. Codex controls how the quotation appears, including whether it can be shown when a strict output format is required.

- Each rewrite uses one additional [ephemeral Codex CLI request](https://learn.chatgpt.com/docs/non-interactive-mode) with your existing login. Expect extra latency and usage. The child runs read-only in a temporary working directory with hooks, plugins, shell tools, apps and web search disabled.
- The plugin passes the message text and selected skill instructions to the rewrite call. It does not read the conversation transcript, include attachments or maintain a prompt history. The main Codex chat still has its normal context and storage behavior.
- Settings live under `PLUGIN_DATA`. Imports live in `PLUGIN_DATA/skills/<name>/SKILL.md`. The plugin uses an MCP server over standard input and output and an embedded [MCP Apps](https://developers.openai.com/plugins/build/chatgpt-ui) panel. It opens no listening port.
- The engine accepts 16 KiB of input text, 96 KiB of combined skill data and 16 KiB of output. It times out after 35 seconds. If rewriting fails in **Show & run**, Codex continues with the original and a warning. A preview failure stops the request.

## Troubleshooting

If `:pr` is interpreted as plain text, check that the plugin is enabled and its hook is trusted. Start a new local chat after installation. If the panel does not render, check Node.js availability and the `prompt_rewriter` MCP connection. Use `:pr help` for text controls.

To update the installation, refresh the marketplace and reinstall the plugin. Review any changed hook in Codex.

```sh
codex plugin marketplace upgrade brtechscloud
codex plugin add prompt-rewriter@brtechscloud
```

To uninstall the plugin, run `codex plugin remove prompt-rewriter@brtechscloud`.

## Development

The package lives in [plugins/prompt-rewriter](plugins/prompt-rewriter). Run `node --test` for offline tests with isolated settings, mocked GitHub responses and a stub CLI. The tests do not require a Codex login.
