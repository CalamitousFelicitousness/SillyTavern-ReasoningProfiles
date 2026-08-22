/**
 * Profile registry tests. Run with: node tests/profiles.test.mjs
 *
 * profiles.js imports nothing from SillyTavern, so apply() and detect() are
 * directly testable. Add a case here when a provider changes its API surface.
 */
import assert from 'node:assert';

const { profiles } = await import(new URL('../profiles.js', import.meta.url));
const byId = Object.fromEntries(profiles.map(p => [p.id, p]));

/** Run a profile's apply() on a fresh patch, like the extension's listener does. */
function run(id, values, model) {
    const profile = byId[id];
    assert.ok(profile, `missing profile ${id}`);
    const normalized = typeof profile.normalize === 'function' ? profile.normalize({ ...values }) : { ...values };
    const patch = {};
    profile.apply(patch, normalized, { source: 'test', model });
    return patch;
}

// Mirror of SillyTavern's getChatCompletionModel switch (public/scripts/openai.js).
// Only the sources these profiles care about; enough to prove detect() reads the
// active source's model and nothing else.
const MODEL_FIELD = {
    openai: 'openai_model',
    azure_openai: 'azure_openai_model',
    claude: 'claude_model',
    custom: 'custom_model',
    deepseek: 'deepseek_model',
    xai: 'xai_model',
    zai: 'zai_model',
    moonshot: 'moonshot_model',
    openrouter: 'openrouter_model',
    linkapi: 'linkapi_model',
    nanogpt: 'nanogpt_model',
    chutes: 'chutes_model',
    siliconflow: 'siliconflow_model',
};

/** Mirror index.js tryAutoDetect: resolve the active model, first match wins. */
function autoDetect(oai) {
    const model = oai[MODEL_FIELD[oai.chat_completion_source]] || '';
    for (const profile of profiles) {
        if (typeof profile.detect !== 'function') continue;
        if (profile.detect(oai, { model })) return profile.id;
    }
    return null;
}

// oai_settings never clears a provider's model field, so every one of these is
// still populated from whenever that provider was last used. Spread into each
// detect case so a profile reading a foreign field fails loudly.
const STALE = {
    openai_model: 'o3-mini',
    claude_model: 'claude-opus-5',
    moonshot_model: 'kimi-k3',
    xai_model: 'grok-4.6',
    zai_model: 'glm-5.3',
    deepseek_model: 'deepseek-v4-pro',
    custom_model: 'qwen3-max',
    openrouter_model: 'moonshotai/kimi-k2.6',
    linkapi_model: 'gpt-5.5-pro',
    nanogpt_model: 'deepseek-v4-flash',
    chutes_model: 'glm-5.3',
    siliconflow_model: 'qwen3-max',
};

/** A settings object on `source` whose own model field is `model`. */
function on(source, model, extra = {}) {
    return { ...STALE, ...extra, chat_completion_source: source, [MODEL_FIELD[source]]: model };
}

const CASES = [
    // ---- openai-effort ----
    ['openai: auto sends nothing', () => {
        assert.deepStrictEqual(run('openai-effort', { effort: 'auto' }, 'gpt-5.6'), {});
    }],
    ['openai: gpt-5.6 remaps minimal -> low', () => {
        assert.strictEqual(run('openai-effort', { effort: 'minimal' }, 'gpt-5.6-terra').reasoning_effort, 'low');
    }],
    ['openai: gpt-5.6 remaps max -> xhigh', () => {
        assert.strictEqual(run('openai-effort', { effort: 'max' }, 'gpt-5.6').reasoning_effort, 'xhigh');
    }],
    ['openai: gpt-5.2 keeps minimal', () => {
        assert.strictEqual(run('openai-effort', { effort: 'minimal' }, 'gpt-5.2').reasoning_effort, 'minimal');
    }],
    ['openai: xhigh passes through', () => {
        assert.strictEqual(run('openai-effort', { effort: 'xhigh' }, 'gpt-5.6').reasoning_effort, 'xhigh');
    }],

    // ---- zai-glm ----
    ['glm-4.6: thinking off really disables', () => {
        const p = run('zai-glm', { thinking: false, effort: 'auto' }, 'glm-4.6');
        assert.deepStrictEqual(p.thinking, { type: 'disabled' });
        assert.strictEqual(p.$$_show_thoughts, false);
        assert.strictEqual(p.reasoning_effort, undefined);
    }],
    ['glm-5.3: thinking off becomes enabled+low, thoughts hidden', () => {
        const p = run('zai-glm', { thinking: false, effort: 'auto' }, 'glm-5.3');
        assert.deepStrictEqual(p.thinking, { type: 'enabled' });
        assert.strictEqual(p.reasoning_effort, 'low');
        assert.strictEqual(p.$$_show_thoughts, false);
    }],
    ['glm-5.3: thinking on with max effort', () => {
        const p = run('zai-glm', { thinking: true, effort: 'max' }, 'glm-5.3');
        assert.deepStrictEqual(p.thinking, { type: 'enabled' });
        assert.strictEqual(p.reasoning_effort, 'max');
        assert.strictEqual(p.$$_show_thoughts, true);
    }],
    ['glm-5.3: explicit effort survives thinking off', () => {
        assert.strictEqual(run('zai-glm', { thinking: false, effort: 'high' }, 'glm-5.3').reasoning_effort, 'high');
    }],

    // ---- moonshot-kimi-k2 ----
    ['kimi k2.6: preserve sets keep=all', () => {
        assert.deepStrictEqual(run('moonshot-kimi-k2', { thinking: true, preserve: true }, 'kimi-k2.6').thinking, { type: 'enabled', keep: 'all' });
    }],
    ['kimi k2.5: preserve unsupported, no keep', () => {
        assert.deepStrictEqual(run('moonshot-kimi-k2', { thinking: true, preserve: true }, 'kimi-k2.5').thinking, { type: 'enabled' });
    }],
    ['kimi k2.7-code: forces thinking and keep on', () => {
        const p = run('moonshot-kimi-k2', { thinking: false, preserve: false }, 'kimi-k2.7-code');
        assert.deepStrictEqual(p.thinking, { type: 'enabled', keep: 'all' });
        assert.strictEqual(p.$$_show_thoughts, true);
    }],
    ['kimi k2.x: always drops reasoning_effort', () => {
        assert.deepStrictEqual(run('moonshot-kimi-k2', { thinking: true }, 'kimi-k2.6').$$_exclude, ['reasoning_effort']);
    }],

    // ---- xai-grok ----
    ['grok-4.5: xhigh degrades to high', () => {
        assert.strictEqual(run('xai-grok', { effort: 'xhigh', stripUnsupported: false }, 'grok-4.5').reasoning_effort, 'high');
    }],
    ['grok-4.6: xhigh preserved', () => {
        assert.strictEqual(run('xai-grok', { effort: 'xhigh', stripUnsupported: false }, 'grok-4.6').reasoning_effort, 'xhigh');
    }],
    ['grok-4.20-multi-agent: xhigh preserved', () => {
        assert.strictEqual(run('xai-grok', { effort: 'xhigh', stripUnsupported: false }, 'grok-4.20-multi-agent').reasoning_effort, 'xhigh');
    }],
    ['grok: medium reaches the wire', () => {
        assert.strictEqual(run('xai-grok', { effort: 'medium', stripUnsupported: false }, 'grok-4.6').reasoning_effort, 'medium');
    }],
    ['grok: strip drops penalties and stop', () => {
        assert.deepStrictEqual(
            run('xai-grok', { effort: 'auto', stripUnsupported: true }, 'grok-4.6').$$_exclude,
            ['presence_penalty', 'frequency_penalty', 'stop'],
        );
    }],
    ['grok: auto sends no effort', () => {
        assert.strictEqual(run('xai-grok', { effort: 'auto', stripUnsupported: false }, 'grok-4.6').reasoning_effort, undefined);
    }],

    // ---- deepseek-thinking ----
    ['deepseek: thinking off drops effort', () => {
        const p = run('deepseek-thinking', { thinking: false, effort: 'max' }, 'deepseek-v4-pro');
        assert.deepStrictEqual(p.thinking, { type: 'disabled' });
        assert.deepStrictEqual(p.$$_exclude, ['reasoning_effort']);
        assert.strictEqual(p.reasoning_effort, undefined);
    }],
    ['deepseek: max effort sent', () => {
        assert.strictEqual(run('deepseek-thinking', { thinking: true, effort: 'max' }, 'deepseek-v4-pro').reasoning_effort, 'max');
    }],

    // ---- auto-detect: every native source, all foreign fields stale ----
    ['detect: openai', () => assert.strictEqual(autoDetect(on('openai', 'gpt-5.6')), 'openai-effort')],
    ['detect: azure', () => assert.strictEqual(autoDetect(on('azure_openai', 'gpt-5.4')), 'openai-effort')],
    ['detect: claude', () => assert.strictEqual(autoDetect(on('claude', 'claude-opus-5')), 'anthropic-thinking-budget')],
    ['detect: zai', () => assert.strictEqual(autoDetect(on('zai', 'glm-5.3')), 'zai-glm')],
    ['detect: xai', () => assert.strictEqual(autoDetect(on('xai', 'grok-4.6')), 'xai-grok')],
    ['detect: deepseek', () => assert.strictEqual(autoDetect(on('deepseek', 'deepseek-v4-pro')), 'deepseek-thinking')],
    ['detect: moonshot k3', () => assert.strictEqual(autoDetect(on('moonshot', 'kimi-k3')), 'moonshot-kimi-k3')],
    ['detect: moonshot k2.6', () => assert.strictEqual(autoDetect(on('moonshot', 'kimi-k2.6')), 'moonshot-kimi-k2')],

    // ---- auto-detect: regressions for reading foreign model fields ----
    // Reported symptom: switching to DeepSeek selected the Kimi profile because
    // moonshot_model / openrouter_model still held a Kimi id from earlier use.
    ['detect: deepseek is not hijacked by a stale Kimi model', () => {
        assert.strictEqual(autoDetect(on('deepseek', 'deepseek-v4-pro', { moonshot_model: 'kimi-k3', openrouter_model: 'moonshotai/kimi-k3' })), 'deepseek-thinking');
    }],
    ['detect: xai is not hijacked by a stale Kimi model', () => {
        assert.strictEqual(autoDetect(on('xai', 'grok-4.6', { moonshot_model: 'kimi-k3' })), 'xai-grok');
    }],
    ['detect: zai is not hijacked by a stale Qwen3 model', () => {
        assert.strictEqual(autoDetect(on('zai', 'glm-5.3', { custom_model: 'qwen3-max' })), 'zai-glm');
    }],
    ['detect: openai is not hijacked by a stale Grok model', () => {
        assert.strictEqual(autoDetect(on('openai', 'gpt-5.6', { xai_model: 'grok-4.6' })), 'openai-effort');
    }],
    ['detect: moonshot is not hijacked by a stale o-series model', () => {
        assert.strictEqual(autoDetect(on('moonshot', 'kimi-k3', { openai_model: 'o3-mini' })), 'moonshot-kimi-k3');
    }],

    // ---- auto-detect: models reached through an aggregator still resolve ----
    ['detect: kimi k3 via openrouter', () => assert.strictEqual(autoDetect(on('openrouter', 'moonshotai/kimi-k3')), 'moonshot-kimi-k3')],
    ['detect: kimi k2.6 via nanogpt', () => assert.strictEqual(autoDetect(on('nanogpt', 'moonshotai/kimi-k2.6')), 'moonshot-kimi-k2')],
    ['detect: grok via openrouter', () => assert.strictEqual(autoDetect(on('openrouter', 'x-ai/grok-4.6')), 'xai-grok')],
    ['detect: glm via chutes', () => assert.strictEqual(autoDetect(on('chutes', 'zai-org/glm-5.3')), 'zai-glm')],
    ['detect: deepseek via openrouter', () => assert.strictEqual(autoDetect(on('openrouter', 'deepseek/deepseek-v4-pro')), 'deepseek-thinking')],
    ['detect: gpt-5 via linkapi', () => assert.strictEqual(autoDetect(on('linkapi', 'gpt-5.5-pro')), 'openai-effort')],
    ['detect: qwen3 via siliconflow', () => assert.strictEqual(autoDetect(on('siliconflow', 'Qwen/Qwen3-235B')), 'qwen3-template-kwargs')],
    ['detect: custom o-series', () => assert.strictEqual(autoDetect(on('custom', 'o3-mini')), 'openai-effort')],
    ['detect: custom z.ai url', () => assert.strictEqual(autoDetect(on('custom', 'glm-5.3', { custom_url: 'https://api.z.ai/v1' })), 'zai-glm')],

    // ---- registry hygiene ----
    ['every profile id is unique', () => {
        const ids = profiles.map(p => p.id);
        assert.strictEqual(new Set(ids).size, ids.length);
    }],
    ['no detect() reads a *_model field off oai_settings', () => {
        // The active model arrives via ctx.model. Reading oai_settings directly is
        // the bug this suite exists to prevent, so assert on the source text.
        for (const p of profiles) {
            if (typeof p.detect !== 'function') continue;
            const src = p.detect.toString();
            assert.ok(!/_model\b/.test(src), `${p.id} detect() reads a *_model field: ${src}`);
        }
    }],
    ['every select default is one of its options', () => {
        for (const p of profiles) {
            for (const c of p.controls) {
                if (c.type === 'select') {
                    assert.ok(c.options.includes(c.default), `${p.id}.${c.key} default ${c.default} not in options`);
                }
            }
        }
    }],
    ['overrides() returns an array for every profile', () => {
        for (const p of profiles) {
            if (typeof p.overrides !== 'function') continue;
            const values = Object.fromEntries(p.controls.map(c => [c.key, c.default]));
            assert.ok(Array.isArray(p.overrides(values, { model: 'test' })), `${p.id} overrides() did not return an array`);
        }
    }],
    ['apply() never throws with defaults on an unknown model', () => {
        for (const p of profiles) {
            const values = Object.fromEntries(p.controls.map(c => [c.key, c.default]));
            p.apply({}, values, { source: 'test', model: 'some-unknown-model' });
        }
    }],
];

let failed = 0;
for (const [name, fn] of CASES) {
    try {
        fn();
        console.log(`ok   ${name}`);
    } catch (error) {
        failed++;
        console.log(`FAIL ${name}\n       ${error.message}`);
    }
}

console.log();
console.log(failed ? `${failed} FAILED of ${CASES.length}` : `all ${CASES.length} cases pass`);
process.exit(failed ? 1 : 0);
