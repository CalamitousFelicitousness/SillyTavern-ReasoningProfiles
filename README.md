# SillyTavern Reasoning Profiles

A SillyTavern third-party extension that injects per-provider reasoning and thinking parameters into chat completion requests. Use this when SillyTavern's built-in "Reasoning Effort" dropdown does not match the request shape your provider expects.

## Scope (v1)

**This extension works with the Custom (OpenAI-compatible), Claude, and Moonshot chat completion sources.** Injection depends on the backend merging `custom_include_body` into the upstream request, which those three handlers do. Other providers (Z.AI, NanoGPT, etc.) have their own baked-in reasoning handling and drop arbitrary body fields from the frontend, so supporting them requires the same per-provider backend change first.

If you're using a provider outside that list directly through SillyTavern's dedicated slot, use SillyTavern's built-in reasoning controls instead. If you're routing those models through the Custom provider (e.g. via an OpenAI-compatible proxy like AIHubMix, OpenRouter, or BytePlus), this extension is for you.

## Why this exists

Different providers use different JSON shapes to control reasoning depth:

| Provider | Request shape |
| --- | --- |
| OpenAI o1/o3/o5 | `reasoning_effort: "low" \| "medium" \| "high"` (top level) |
| Anthropic Claude (3.7 / Opus 4 / Sonnet 4 / Haiku 4.5) | `thinking: { type: "enabled", budget_tokens: N }` |
| Anthropic Claude (Opus 4.6+ / Sonnet 4.6 / Opus 4.7) | `thinking: { type: "adaptive" }` paired with `output_config: { effort: "low" \| "medium" \| "high" \| "max" }` |
| BytePlus Seed 2.0 | `thinking: { type: "enabled" }` paired with `reasoning: { effort: "minimal" \| "low" \| "medium" \| "high" }` |
| Z.AI GLM-4.5 / 4.6 | `thinking: { type: "enabled" \| "disabled" }` |
| Qwen3 (various routers) | `chat_template_kwargs: { enable_thinking: true \| false }` |
| Moonshot Kimi K3 | `thinking: { type: "enabled" \| "disabled" }` paired with `reasoning_effort: "low" \| "high" \| "max"`, plus server-pinned sampling parameters |

SillyTavern's built-in dropdown only sends the OpenAI-style `reasoning_effort` field. When using providers that expect one of the other shapes via the Custom provider slot, users typically have to hand-edit YAML under "Include Body Parameters" for every change. This extension centralizes the control surface and injects the correct shape right before the request is sent.

## Installation

1. In SillyTavern, open Extensions (the cubes icon at the top).
2. Click "Install Extension".
3. Paste the repository URL: `https://github.com/CalamitousFelicitousness/SillyTavern-ReasoningProfiles`
4. Reload SillyTavern.
5. Open the Extensions panel and find "Reasoning Profiles".

The extension must be cloned into a folder named exactly `SillyTavern-ReasoningProfiles` under `public/scripts/extensions/third-party/`. The SillyTavern third-party installer does this for you.

## Usage

1. Open the Reasoning Profiles drawer in the Extensions panel.
2. Enable "Reasoning profile injection".
3. Pick a profile that matches your provider from the dropdown, or leave "Auto-select profile" on to have the extension pick one based on your current chat completion source and model.
4. Adjust the profile's controls (thinking on/off, effort level, budget tokens, etc.).
5. Expand the "Preview injected body" section to see exactly what JSON patch will be merged into the next chat completion request.

## Shipped profiles

- **OpenAI reasoning_effort** - `none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`. Set to `auto` to leave whatever the built-in dropdown produced untouched. GPT-5.6 rejects `minimal` and reserves `max` for the Responses API, so on that family they are rewritten to `low` and `xhigh` respectively.
- **Anthropic thinking (adaptive / enabled / disabled)** - mode selector covers both Claude shapes. `enabled` mode sets `thinking: { type: "enabled", budget_tokens: N }` (for 3.7 / Opus 4 / Sonnet 4 / Haiku 4.5). `adaptive` mode sets `thinking: { type: "adaptive" }` and `output_config.effort` to `low` / `medium` / `high` / `xhigh` / `max` (for Opus 4.6+ / Sonnet 4.6 / Opus 4.7, which reject `type=enabled`). `disabled` sends `thinking: { type: "disabled" }`. Additional controls (adaptive mode only): `Show reasoning summary` toggles `thinking.display = "summarized"` on or off - on returns a condensed summary of the thinking, off returns nothing (Anthropic deliberately does not expose verbatim chain-of-thought as anti-distillation policy). `Interleaved thinking with tools` injects the `anthropic-beta: interleaved-thinking-2025-05-14` header so thinking can interleave with `tool_use` blocks. `Strip temperature / top_p / top_k` adds those keys to `custom_exclude_body` because Opus 4.7 rejects sampling parameters.
- **BytePlus Seed** - paired `thinking` + `reasoning.effort`. Toggling thinking off auto-clamps effort to `minimal` because the BytePlus API rejects other combinations.
- **Z.AI GLM** - `thinking` on/off paired with `reasoning_effort` (`low` / `high` / `max`). GLM-5.3 and newer always reason and reject `thinking.type: "disabled"`, so on those models the toggle only hides the thoughts: the request still goes out as `enabled`, with the lightest effort, which is Z.AI's own documented migration path.
- **Qwen3 chat_template_kwargs** - routes `enable_thinking` via `chat_template_kwargs` for Qwen3 models through OpenAI-compatible routers.
- **Moonshot Kimi K3** - `thinking` on/off paired with `reasoning_effort` (`low` / `high` / `max` only; other values fall back to `max`, so `auto` leaves SillyTavern's dropdown untouched). K3 pins its sampling parameters server-side and 400s on any other value, so `Pin fixed sampling params` writes the accepted pair: `temperature` 1 with thinking on, 0.6 with it off, plus `top_p` 0.95 and both penalties 0. Pinning rather than `$$_exclude`, so it works on sources that ignore `custom_exclude_body`.
- **Moonshot Kimi K2.x** - `thinking` on/off plus `Preserved thinking`, which sets `thinking.keep = "all"` so reasoning from earlier turns stays in context. `reasoning_effort` is K3-only and is rejected here, so the profile always drops it via `$$_exclude`. Preservation needs K2.6 or newer; `kimi-k2.7-code` forces both thinking and preservation on and rejects `type: "disabled"`.
- **xAI Grok** - `reasoning_effort` of `low` / `medium` / `high` / `xhigh`. Reasoning cannot be disabled on any Grok model, so there is no toggle. `xhigh` needs `grok-4.6` or newer and is rewritten to `high` elsewhere, since older models would silently downgrade it anyway. `Strip penalties and stop strings` drops `presence_penalty`, `frequency_penalty` and `stop`, which xAI rejects on reasoning models. SillyTavern's own backend clamps `reasoning_effort` to `low` or `high`, so this profile is the only way to reach `medium` and `xhigh`.
- **DeepSeek** - `thinking` on/off paired with `reasoning_effort` (`low` / `high` / `max`, defaulting to `high` upstream). `medium` and `xhigh` are folded into `high` by DeepSeek, so they are not offered.
- **Raw YAML (escape hatch)** - paste any YAML or JSON object and it will be merged into the request body. Use this for providers that are not yet profiled.

## Auto-detect rules

When "Auto-select profile" is enabled, the extension listens for chat completion source and model changes and switches profiles based on:

"Active model" below always means the model of the currently selected source,
resolved through SillyTavern's own `getChatCompletionModel()`. Reaching a model
through an aggregator still matches, because the aggregator's model ID is the
active one (`moonshotai/kimi-k3` on OpenRouter matches the Kimi K3 row).

| Profile | Triggers when |
| --- | --- |
| OpenAI reasoning_effort | Source is OpenAI or Azure OpenAI, or the active model matches `o1`, `o3`, `o5`, `gpt-5` |
| Anthropic thinking (adaptive / enabled / disabled) | Source is Claude |
| BytePlus Seed | Source is Custom and the custom URL contains `byteplus.com` or `bytepluses.com` |
| Z.AI GLM | Source is Z.AI, the Custom URL contains `z.ai` or `bigmodel.cn`, or the active model matches `glm-` |
| Qwen3 chat_template_kwargs | Active model matches `qwen3` or `qwen-3` |
| Moonshot Kimi K3 | Active model matches `kimi-k3` |
| Moonshot Kimi K2.x | Active model matches `kimi-k2` |
| xAI Grok | Source is xAI, or the active model matches `grok-` |
| DeepSeek | Source is DeepSeek, or the active model matches `deepseek-` |

Auto-detect only changes the preselected profile. Your per-profile control values are never overwritten.

Matching is first-hit in registry order, so ordering and precision both matter.
`detect(oai_settings, ctx)` receives the resolved active model as `ctx.model`,
and it must never read a `*_model` field off `oai_settings` directly:
SillyTavern keeps every provider's model field populated at once and never clears
them, so a leftover value matches long after you switched away. That is what made
selecting DeepSeek pick the Kimi profile when `moonshot_model` still held a Kimi
ID. `tests/profiles.test.mjs` asserts no `detect()` reads those fields.

## How injection works

The extension hooks SillyTavern's `CHAT_COMPLETION_SETTINGS_READY` event, runs the selected profile's `apply()` function on a fresh patch object, and then routes the patch into one of four places:

- Regular keys go into `custom_include_body` (merged with anything already there - profile keys win on conflict).
- A reserved `$$_headers` object (if present) is merged into `custom_include_headers`. Use this for HTTP headers like `anthropic-beta`.
- A reserved `$$_exclude` array (if present) is unioned into `custom_exclude_body`. Use this to drop request-body keys the upstream rejects (for example `top_k` on Opus 4.7).
- A reserved `$$_show_thoughts` boolean (if present) temporarily overrides `oai_settings.show_thoughts` for the duration of one generation, then restores it on `GENERATION_ENDED` / `GENERATION_STOPPED`. Use this when the profile already owns the thinking on/off decision (e.g. Anthropic mode = adaptive/enabled/disabled) so reasoning-panel visibility follows the profile automatically.

The Custom provider's request whitelist on the backend drops `reasoning_effort` entirely, so there's no stray field to clean up. The extension's hook fires after all of SillyTavern's provider-specific request assembly, so profile fields always have the last word.

## UI dimming for overridden controls

When a profile owns one of SillyTavern's built-in Chat Completion controls, the extension dims that control in the settings panel and adds a tooltip explaining why. This makes it obvious that changing the dimmed control has no effect while the profile is active. Each profile declares which controls it owns via an `overrides` array of CSS selectors. Currently used selectors:

- `#openai_reasoning_effort` - the Reasoning Effort dropdown
- `#openai_show_thoughts` - the Request Model Reasoning checkbox
- `#openai_verbosity` - the Verbosity dropdown (Anthropic, when the profile sets `output_config.effort` itself)
- `#temp_openai`, `#top_p_openai`, `#top_k_openai`, `#pres_pen_openai`, `#freq_pen_openai` - sampling controls, when a profile strips or pins them

Dimming is removed automatically when the extension is disabled, when a different profile is selected, or when the chat completion source is not one of the injectable sources.

## Adding a profile

Profiles live in `profiles.js` as plain objects in a frozen array. Adding a new provider is one object literal:

```javascript
{
    id: 'my-provider',
    displayName: 'My Provider',
    description: 'What it does.',
    controls: [
        { key: 'thinking', type: 'toggle', label: 'Enable thinking', default: true },
    ],
    apply(generate_data, values) {
        generate_data.my_custom_field = values.thinking;
        delete generate_data.reasoning_effort;
    },
    detect(oai_settings, { model }) {
        return oai_settings?.chat_completion_source === 'my-source';
    },
}
```

Control types: `toggle` (checkbox), `select` (dropdown), `number` (numeric input), `text` (textarea). Each profile can optionally declare a `normalize(values)` function to clamp invalid combinations before they are applied.

Inside `apply()`, regular keys you set on `generate_data` flow to the request body. Three reserved sentinel keys route elsewhere: `generate_data.$$_headers = { 'X-Foo': 'bar' }` writes to `custom_include_headers`, `generate_data.$$_exclude = ['top_k', 'top_p']` writes to `custom_exclude_body`, and `generate_data.$$_show_thoughts = true` temporarily overrides `oai_settings.show_thoughts` for one generation. Profiles can also declare `overrides: ['#some_selector']` to visually dim SillyTavern's built-in controls that they take over.

Pull requests adding profiles are welcome.

## Compatibility

Requires SillyTavern with the `CHAT_COMPLETION_SETTINGS_READY` event (present in recent versions). No external dependencies, and uninstalling the extension leaves no residue.

The Custom source works on stock SillyTavern. Claude, Moonshot, Z.AI, xAI and DeepSeek additionally need a backend that merges `custom_include_body` into those providers' request assembly, which upstream does not do.

## License

AGPL-3.0 - see the LICENSE file.
