/**
 * Reasoning profile registry.
 *
 * Each profile describes how to control reasoning/thinking for a specific
 * provider family. Adding a new profile = appending one object literal to
 * the `profiles` array below. No ST imports here - pure data + pure functions.
 *
 * Profile shape:
 *   {
 *     id:          string, stable key persisted in settings
 *     displayName: string, shown in the profile dropdown
 *     description: string, shown below the dropdown
 *     controls:    Array of control descriptors (see below)
 *     normalize?:  (values) => sanitized values. Pure. Called in UI and apply.
 *     apply:       (generate_data, values, ctx) => void. Mutates in place.
 *     detect?:     (oai_settings) => boolean. Used by auto-detect.
 *   }
 *
 * Control descriptor shape:
 *   {
 *     key:      string, storage key under settings.values[profileId]
 *     type:     'toggle' | 'select' | 'number' | 'text'
 *     label:    string
 *     default:  any
 *     options?: string[]  (for 'select')
 *     min?:     number    (for 'number')
 *     max?:     number    (for 'number')
 *     step?:    number    (for 'number')
 *     placeholder?: string (for 'text')
 *   }
 *
 * The apply function receives `ctx` with { source, model } pulled from
 * generate_data so profiles can no-op on irrelevant combos without
 * re-reading ST settings.
 */

/**
 * Resolve a stored value for a control, falling back to its default.
 * @param {object} values
 * @param {object} control
 */
function v(values, control) {
    const val = values?.[control.key];
    return val === undefined ? control.default : val;
}

/**
 * Minimal YAML-ish parser. Handles the common case of top-level keys + one
 * level of nested mappings + scalars. Falls back to JSON.parse for objects
 * already in JSON form. Not a spec-compliant parser - just enough for
 * hand-written reasoning parameter blocks. Exported so the hook listener
 * can read/merge existing custom_include_body strings.
 * @param {string} input
 * @returns {object}
 */
export function parseSimpleYaml(input) {
    if (!input || typeof input !== 'string') return {};
    const trimmed = input.trim();
    if (!trimmed) return {};
    // JSON pass-through
    if (trimmed.startsWith('{')) {
        try { return JSON.parse(trimmed); } catch { /* fall through */ }
    }

    const result = {};
    const lines = trimmed.split(/\r?\n/);
    let currentKey = null;
    let currentObj = null;

    const coerce = (raw) => {
        const s = raw.trim();
        if (s === '') return '';
        if (s === 'true') return true;
        if (s === 'false') return false;
        if (s === 'null' || s === '~') return null;
        if (/^-?\d+$/.test(s)) return parseInt(s, 10);
        if (/^-?\d*\.\d+$/.test(s)) return parseFloat(s);
        // Strip quotes
        if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
            return s.slice(1, -1);
        }
        return s;
    };

    for (const rawLine of lines) {
        if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
        const indent = rawLine.length - rawLine.trimStart().length;
        const line = rawLine.trim();
        const colon = line.indexOf(':');
        if (colon === -1) continue;
        const key = line.slice(0, colon).trim();
        const value = line.slice(colon + 1);

        if (indent === 0) {
            if (value.trim() === '') {
                // Start of nested mapping
                currentKey = key;
                currentObj = {};
                result[key] = currentObj;
            } else {
                result[key] = coerce(value);
                currentKey = null;
                currentObj = null;
            }
        } else if (currentObj) {
            currentObj[key] = coerce(value);
        }
    }
    return result;
}

/**
 * Reconcile a thinking toggle with models that cannot turn thinking off.
 * GLM-5.3 and newer reject thinking.type 'disabled' outright, so "off" has to
 * mean something else. Z.AI's own migration note is to send enabled + the
 * lightest effort, which is what this returns while keeping thoughts hidden.
 * @param {boolean} wantsThinking User's toggle state
 * @param {string} effort 'auto' | 'low' | 'high' | 'max'
 * @param {boolean} alwaysThinks Model rejects disabled thinking
 * @returns {{ thinking: boolean, effort: string, showThoughts: boolean }}
 */
function resolveForcedThinking(wantsThinking, effort, alwaysThinks) {
    if (!alwaysThinks || wantsThinking) {
        return { thinking: wantsThinking, effort, showThoughts: wantsThinking };
    }
    return { thinking: true, effort: effort === 'auto' ? 'low' : effort, showThoughts: false };
}

export const profiles = Object.freeze([
    {
        id: 'openai-effort',
        displayName: 'OpenAI reasoning_effort',
        description: 'Top-level reasoning_effort for o-series and GPT-5.x. GPT-5.6 rejects "minimal" and reserves "max" for the Responses API, so both are remapped on that family.',
        controls: [
            {
                key: 'effort',
                type: 'select',
                label: 'Effort',
                options: ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
                default: 'auto',
            },
        ],
        overrides: ['#openai_reasoning_effort'],
        apply(generateData, values, context = {}) {
            const effort = v(values, this.controls[0]);
            if (effort === 'auto') {
                // Leave whatever ST already set (or didn't set)
                return;
            }

            let effective = effort;
            if (/gpt-5\.6/.test(String(context.model || ''))) {
                // 400s on 'minimal'; 'max' exists only on the Responses API here.
                if (effective === 'minimal') effective = 'low';
                if (effective === 'max') effective = 'xhigh';
            }
            generateData.reasoning_effort = effective;
        },
        detect(oai) {
            const source = oai?.chat_completion_source;
            if (source === 'openai' || source === 'azure_openai') return true;
            // openai_model belongs to the OpenAI panel and keeps its last value on
            // other sources. Auto-detect is first-match-wins and this profile is
            // first, so testing it unscoped would shadow every provider below.
            if (source !== 'custom') return false;
            return /(^|\/)(o1|o3|o5|gpt-5)/i.test(String(oai?.custom_model || ''));
        },
    },

    {
        id: 'anthropic-thinking-budget',
        displayName: 'Anthropic thinking (adaptive / enabled / disabled)',
        description: 'Claude extended thinking. Use "adaptive" + effort for Opus 4.6 and newer, Sonnet 4.6/5 and Fable 5. Use "enabled" + budget_tokens for Claude 3.7, Opus 4, Sonnet 4, Haiku 4.5. "disabled" turns it off, except on Fable 5.',
        overrides(values = {}, context = {}) {
            const normalized = this.normalize(values);
            const mode = v(normalized, this.controls[0]);
            const stripSampling = v(normalized, this.controls[5]);
            const isClaude5 = /claude-(fable|opus-5|sonnet-5)/.test(String(context.model || ''));

            // Always ours: we write thinking directly and force show_thoughts.
            const selectors = ['#openai_reasoning_effort', '#openai_show_thoughts'];

            // ST only applies Verbosity when nothing else set output_config.effort.
            // Adaptive always sets it, and disabled drops the key on Claude 5.
            if (mode === 'adaptive' || (mode === 'disabled' && isClaude5)) {
                selectors.push('#openai_verbosity');
            }

            if (mode === 'adaptive' && stripSampling) {
                selectors.push('#temp_openai', '#top_p_openai', '#top_k_openai');
            }

            return selectors;
        },
        controls: [
            {
                key: 'mode',
                type: 'select',
                label: 'Mode',
                options: ['adaptive', 'enabled', 'disabled'],
                default: 'adaptive',
            },
            { key: 'budget', type: 'number', label: 'Budget tokens (enabled mode)', default: 8192, min: 1024, max: 64000, step: 256 },
            {
                key: 'effort',
                type: 'select',
                label: 'Effort (adaptive mode)',
                options: ['low', 'medium', 'high', 'xhigh', 'max'],
                default: 'medium',
            },
            {
                key: 'showSummary',
                type: 'toggle',
                label: 'Show reasoning summary (adaptive mode)',
                default: true,
            },
            {
                key: 'interleaved',
                type: 'toggle',
                label: 'Interleaved thinking with tools (beta header)',
                default: false,
            },
            {
                key: 'stripSampling',
                type: 'toggle',
                label: 'Strip temperature / top_p / top_k (Opus 4.7+ / Claude 5, adaptive)',
                default: false,
            },
        ],
        normalize(values) {
            const out = { ...values };
            // Migrate legacy boolean `thinking` from when this profile only had on/off + budget
            if (out.thinking === true) out.mode = out.mode ?? 'enabled';
            else if (out.thinking === false) out.mode = out.mode ?? 'disabled';
            delete out.thinking;
            // Migrate the old `display` select to the boolean `showSummary` toggle.
            // Anthropic only exposes "summarized" or "no thinking returned" - the
            // verbatim chain of thought is never returned (anti-distillation), so
            // a two-state toggle is the honest UX.
            if (typeof out.display === 'string') {
                if (out.showSummary === undefined) {
                    out.showSummary = out.display === 'summarized';
                }
                delete out.display;
            }
            return out;
        },
        apply(generateData, values, context = {}) {
            const normalized = this.normalize(values);
            const mode = v(normalized, this.controls[0]);
            const budget = v(normalized, this.controls[1]);
            const effort = v(normalized, this.controls[2]);
            const showSummary = v(normalized, this.controls[3]);
            const interleaved = v(normalized, this.controls[4]);
            const stripSampling = v(normalized, this.controls[5]);

            // Model-dependent guards. Unanchored so proxied ids like
            // 'anthropic/claude-opus-5' match too.
            const model = String(context.model || '');
            const isFable = /claude-fable/.test(model);
            const isClaude5 = isFable || /claude-(opus-5|sonnet-5)/.test(model);

            let effectiveMode = mode;
            if (isClaude5 && effectiveMode === 'enabled') {
                // budget_tokens was removed on the 5-series; adaptive + effort replaces it.
                effectiveMode = 'adaptive';
            } else if (isFable && effectiveMode === 'disabled') {
                // Fable thinking is always on - an explicit disabled is rejected.
                effectiveMode = 'adaptive';
            }

            // xhigh landed with Opus 4.7 and is not accepted by the 4.6 generation.
            const effectiveEffort = effort === 'xhigh' && /claude-(opus-4-6|sonnet-4-6)/.test(model)
                ? 'high'
                : effort;

            if (effectiveMode === 'adaptive') {
                generateData.thinking = { type: 'adaptive' };
                if (showSummary) {
                    generateData.thinking.display = 'summarized';
                }
                generateData.output_config = { ...(generateData.output_config || {}), effort: effectiveEffort };
                if (stripSampling) {
                    generateData.$$_exclude = ['temperature', 'top_p', 'top_k'];
                }
            } else if (effectiveMode === 'enabled') {
                generateData.thinking = { type: 'enabled', budget_tokens: Number(budget) || 0 };
            } else {
                generateData.thinking = { type: 'disabled' };
                if (isClaude5) {
                    // Opus 5 rejects disabled thinking above 'high' effort - drop the
                    // effort ST derived from verbosity and let the API default apply.
                    generateData.$$_exclude = [...(generateData.$$_exclude || []), 'output_config'];
                }
            }

            // Reasoning visibility follows the mode - no need for a second toggle.
            generateData.$$_show_thoughts = effectiveMode !== 'disabled';

            if (interleaved) {
                generateData.$$_headers = {
                    ...(generateData.$$_headers || {}),
                    'anthropic-beta': 'interleaved-thinking-2025-05-14',
                };
            }
        },
        detect(oai) {
            return oai?.chat_completion_source === 'claude';
        },
    },

    {
        id: 'byteplus-seed',
        displayName: 'BytePlus Seed (thinking + reasoning.effort)',
        description: 'BytePlus ModelArk Seed 2.0 paired fields. thinking=disabled forces effort=minimal. Note: on Seed-2.0-Pro, reasoning_content is a summary - reasoning_tokens reflect the summary length, not the underlying depth set by effort.',
        overrides: ['#openai_reasoning_effort'],
        controls: [
            {
                key: 'thinking',
                type: 'select',
                label: 'Thinking mode',
                options: ['enabled', 'disabled', 'auto'],
                default: 'enabled',
            },
            {
                key: 'effort',
                type: 'select',
                label: 'Reasoning effort',
                options: ['minimal', 'low', 'medium', 'high'],
                default: 'medium',
            },
        ],
        normalize(values) {
            const out = { ...values };
            // Migrate older boolean values from when thinking was a toggle
            if (out.thinking === true) out.thinking = 'enabled';
            if (out.thinking === false) out.thinking = 'disabled';
            if (out.thinking === 'disabled') {
                out.effort = 'minimal';
            }
            return out;
        },
        apply(generateData, values) {
            const normalized = this.normalize(values);
            const thinking = v(normalized, this.controls[0]);
            const effort = v(normalized, this.controls[1]);
            generateData.thinking = { type: thinking };
            generateData.reasoning = { effort };
        },
        detect(oai) {
            if (oai?.chat_completion_source !== 'custom') return false;
            const url = String(oai?.custom_url || '');
            return /byteplus(es)?\.com/i.test(url);
        },
    },

    {
        id: 'zai-glm',
        displayName: 'Z.AI GLM (thinking + reasoning_effort)',
        description: 'GLM-4.5 / 4.6 take a thinking on/off toggle. GLM-5.3 and newer always reason and reject thinking.type "disabled", so there the toggle only controls whether thoughts are shown.',
        overrides(values = {}) {
            const selectors = ['#openai_show_thoughts'];
            if (v(values, this.controls[1]) !== 'auto') {
                selectors.push('#openai_reasoning_effort');
            }
            return selectors;
        },
        controls: [
            { key: 'thinking', type: 'toggle', label: 'Enable thinking', default: true },
            {
                key: 'effort',
                type: 'select',
                label: 'Reasoning effort (GLM-5.3+; "auto" leaves the model default)',
                options: ['auto', 'low', 'high', 'max'],
                default: 'auto',
            },
        ],
        apply(generateData, values, context = {}) {
            const thinking = v(values, this.controls[0]);
            const effort = v(values, this.controls[1]);

            // GLM-5.3 dropped disabled thinking: sending it fails the request.
            const alwaysThinks = /glm-(5\.[3-9]|[6-9])/i.test(String(context.model || ''));
            const resolved = resolveForcedThinking(thinking, effort, alwaysThinks);

            generateData.thinking = { type: resolved.thinking ? 'enabled' : 'disabled' };
            generateData.$$_show_thoughts = resolved.showThoughts;
            if (resolved.effort !== 'auto') {
                generateData.reasoning_effort = resolved.effort;
            }
        },
        detect(oai) {
            if (oai?.chat_completion_source === 'zai') return true;
            if (oai?.chat_completion_source === 'custom') {
                const url = String(oai?.custom_url || '');
                return /z\.ai|bigmodel\.cn/i.test(url);
            }
            return false;
        },
    },

    {
        id: 'qwen3-template-kwargs',
        displayName: 'Qwen3 chat_template_kwargs',
        description: 'Routes Qwen3 enable_thinking via chat_template_kwargs.',
        controls: [
            { key: 'thinking', type: 'toggle', label: 'Enable thinking', default: true },
        ],
        overrides: ['#openai_show_thoughts'],
        apply(generateData, values) {
            const thinking = v(values, this.controls[0]);
            generateData.chat_template_kwargs = {
                ...(generateData.chat_template_kwargs || {}),
                enable_thinking: !!thinking,
            };
            generateData.$$_show_thoughts = Boolean(thinking);
        },
        detect(oai) {
            const candidates = [
                oai?.custom_model,
                oai?.openrouter_model,
                oai?.chutes_model,
                oai?.siliconflow_model,
                oai?.nanogpt_model,
                oai?.aimlapi_model,
                oai?.aihubmix_model,
            ];
            return candidates.some((m) => m && /qwen-?3/i.test(String(m)));
        },
    },

    {
        id: 'moonshot-kimi-k3',
        displayName: 'Moonshot Kimi K3 (thinking + reasoning_effort)',
        description: 'Kimi K3 pins sampling server-side and 400s on any other value. Pinning writes the accepted pair (temp 1 with thinking on, 0.6 with it off). Effort accepts low/high/max only; other values fall back to max.',
        overrides(values = {}) {
            const selectors = ['#openai_reasoning_effort', '#openai_show_thoughts'];
            if (v(values, this.controls[2])) {
                selectors.push('#temp_openai', '#top_p_openai', '#pres_pen_openai', '#freq_pen_openai');
            }
            return selectors;
        },
        controls: [
            { key: 'thinking', type: 'toggle', label: 'Enable thinking', default: true },
            {
                key: 'effort',
                type: 'select',
                label: 'Reasoning effort ("auto" leaves ST\'s own setting alone)',
                options: ['auto', 'low', 'high', 'max'],
                default: 'auto',
            },
            {
                key: 'pinSampling',
                type: 'toggle',
                label: 'Pin fixed sampling params (temp 1 or 0.6 / top_p 0.95 / penalties 0)',
                default: true,
            },
        ],
        apply(generateData, values) {
            const thinking = v(values, this.controls[0]);
            const effort = v(values, this.controls[1]);
            const pinSampling = v(values, this.controls[2]);

            // The API accepts disabled thinking, despite the docs saying otherwise.
            generateData.thinking = { type: thinking ? 'enabled' : 'disabled' };
            generateData.$$_show_thoughts = Boolean(thinking);

            if (!thinking) {
                // apply() runs on an empty patch, so dropping ST's value needs this.
                generateData.$$_exclude = ['reasoning_effort'];
            } else if (effort !== 'auto') {
                generateData.reasoning_effort = effort;
            }

            if (pinSampling) {
                // Accepted temperature depends on the thinking mode.
                generateData.temperature = thinking ? 1 : 0.6;
                generateData.top_p = 0.95;
                generateData.presence_penalty = 0;
                generateData.frequency_penalty = 0;
            }
        },
        detect(oai) {
            if (oai?.chat_completion_source === 'moonshot') {
                return /kimi-k3/i.test(String(oai?.moonshot_model || ''));
            }
            const candidates = [
                oai?.custom_model,
                oai?.openrouter_model,
                oai?.aihubmix_model,
                oai?.linkapi_model,
                oai?.nanogpt_model,
                oai?.chutes_model,
                oai?.siliconflow_model,
            ];
            return candidates.some((m) => m && /kimi-k3/i.test(String(m)));
        },
    },

    {
        id: 'moonshot-kimi-k2',
        displayName: 'Moonshot Kimi K2.x (thinking + preserved thinking)',
        description: 'K2.5 / K2.6 / K2.7. reasoning_effort is K3-only and is rejected here, so it is dropped. Preserved thinking (thinking.keep) needs K2.6+, and K2.7-code forces both thinking and preservation on.',
        overrides: ['#openai_reasoning_effort', '#openai_show_thoughts'],
        controls: [
            { key: 'thinking', type: 'toggle', label: 'Enable thinking', default: true },
            { key: 'preserve', type: 'toggle', label: 'Preserved thinking (keep reasoning from earlier turns)', default: false },
        ],
        apply(generateData, values, context = {}) {
            const model = String(context.model || '');
            // k2.7-code rejects disabled thinking and always preserves.
            const isCode = /kimi-k2\.7-code/i.test(model);
            const supportsKeep = isCode || /kimi-k2\.[6-9]/i.test(model);

            const thinking = isCode || v(values, this.controls[0]);
            const preserve = isCode || (supportsKeep && v(values, this.controls[1]));

            generateData.thinking = { type: thinking ? 'enabled' : 'disabled' };
            if (preserve) {
                generateData.thinking.keep = 'all';
            }
            generateData.$$_show_thoughts = Boolean(thinking);

            // K2.x rejects reasoning_effort, so drop whatever ST resolved.
            generateData.$$_exclude = ['reasoning_effort'];
        },
        detect(oai) {
            if (oai?.chat_completion_source === 'moonshot') {
                return /kimi-k2/i.test(String(oai?.moonshot_model || ''));
            }
            const candidates = [
                oai?.custom_model,
                oai?.openrouter_model,
                oai?.aihubmix_model,
                oai?.linkapi_model,
                oai?.nanogpt_model,
                oai?.chutes_model,
                oai?.siliconflow_model,
            ];
            return candidates.some((m) => m && /kimi-k2/i.test(String(m)));
        },
    },

    {
        id: 'xai-grok',
        displayName: 'xAI Grok (reasoning_effort)',
        description: 'Grok reasoning cannot be disabled. xhigh needs grok-4.6 or newer and is treated as high elsewhere. Reasoning models also reject penalties and stop strings.',
        overrides(values = {}) {
            const selectors = ['#openai_reasoning_effort'];
            if (v(values, this.controls[1])) {
                selectors.push('#pres_pen_openai', '#freq_pen_openai');
            }
            return selectors;
        },
        controls: [
            {
                key: 'effort',
                type: 'select',
                label: 'Reasoning effort ("auto" leaves ST\'s own setting alone)',
                options: ['auto', 'low', 'medium', 'high', 'xhigh'],
                default: 'auto',
            },
            {
                key: 'stripUnsupported',
                type: 'toggle',
                label: 'Strip penalties and stop strings (rejected by reasoning models)',
                default: true,
            },
        ],
        apply(generateData, values, context = {}) {
            const effort = v(values, this.controls[0]);
            const strip = v(values, this.controls[1]);

            if (effort !== 'auto') {
                // xhigh landed with grok-4.6; older models silently downgrade it.
                const hasXhigh = /grok-(4\.[6-9]|4\.\d\d|[5-9])/i.test(String(context.model || ''));
                generateData.reasoning_effort = effort === 'xhigh' && !hasXhigh ? 'high' : effort;
            }

            if (strip) {
                generateData.$$_exclude = ['presence_penalty', 'frequency_penalty', 'stop'];
            }
        },
        detect(oai) {
            if (oai?.chat_completion_source === 'xai') return true;
            const candidates = [
                oai?.custom_model,
                oai?.openrouter_model,
                oai?.aihubmix_model,
                oai?.linkapi_model,
                oai?.nanogpt_model,
                oai?.chutes_model,
                oai?.siliconflow_model,
            ];
            return candidates.some((m) => m && /grok/i.test(String(m)));
        },
    },

    {
        id: 'deepseek-thinking',
        displayName: 'DeepSeek (thinking + reasoning_effort)',
        description: 'V4-Pro / V4-Flash thinking. Effort accepts low/high/max and defaults to high; medium and xhigh are folded into high upstream.',
        overrides: ['#openai_reasoning_effort', '#openai_show_thoughts'],
        controls: [
            { key: 'thinking', type: 'toggle', label: 'Enable thinking', default: true },
            {
                key: 'effort',
                type: 'select',
                label: 'Reasoning effort ("auto" leaves the model default)',
                options: ['auto', 'low', 'high', 'max'],
                default: 'auto',
            },
        ],
        apply(generateData, values) {
            const thinking = v(values, this.controls[0]);
            const effort = v(values, this.controls[1]);

            generateData.thinking = { type: thinking ? 'enabled' : 'disabled' };
            generateData.$$_show_thoughts = Boolean(thinking);

            if (!thinking) {
                generateData.$$_exclude = ['reasoning_effort'];
            } else if (effort !== 'auto') {
                generateData.reasoning_effort = effort;
            }
        },
        detect(oai) {
            if (oai?.chat_completion_source === 'deepseek') return true;
            const candidates = [
                oai?.custom_model,
                oai?.openrouter_model,
                oai?.aihubmix_model,
                oai?.linkapi_model,
                oai?.nanogpt_model,
                oai?.chutes_model,
                oai?.siliconflow_model,
            ];
            return candidates.some((m) => m && /deepseek/i.test(String(m)));
        },
    },

    {
        id: 'raw-yaml',
        displayName: 'Raw YAML (escape hatch)',
        description: 'Paste any JSON/YAML object and it will be merged into the request body. Use for providers not yet profiled.',
        controls: [
            {
                key: 'body',
                type: 'text',
                label: 'Body fragment (YAML or JSON)',
                default: '',
                placeholder: 'thinking:\n  type: enabled',
            },
        ],
        apply(generateData, values) {
            const raw = v(values, this.controls[0]);
            const parsed = parseSimpleYaml(raw);
            if (parsed && typeof parsed === 'object') {
                Object.assign(generateData, parsed);
            }
        },
    },
]);
