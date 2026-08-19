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

/** Mirror index.js tryAutoDetect: first profile whose detect() passes wins. */
function autoDetect(oai) {
    for (const profile of profiles) {
        if (typeof profile.detect !== 'function') continue;
        if (profile.detect(oai)) return profile.id;
    }
    return null;
}

// oai_settings keeps every provider's model field populated at once, so a stale
// o-series pick in the OpenAI panel is the realistic auto-detect trap.
const STALE = { openai_model: 'o3-mini' };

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

    // ---- auto-detect ordering ----
    ['detect: openai source', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'openai' }), 'openai-effort')],
    ['detect: azure source', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'azure_openai' }), 'openai-effort')],
    ['detect: claude source', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'claude' }), 'anthropic-thinking-budget')],
    ['detect: zai source', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'zai' }), 'zai-glm')],
    ['detect: xai wins over stale openai_model', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'xai' }), 'xai-grok')],
    ['detect: deepseek wins over stale openai_model', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'deepseek' }), 'deepseek-thinking')],
    ['detect: moonshot k3', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'moonshot', moonshot_model: 'kimi-k3' }), 'moonshot-kimi-k3')],
    ['detect: moonshot k2.6', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'moonshot', moonshot_model: 'kimi-k2.6' }), 'moonshot-kimi-k2')],
    ['detect: custom o-series', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'custom', custom_model: 'o3-mini' }), 'openai-effort')],
    ['detect: custom grok via proxy', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'custom', custom_model: 'x-ai/grok-4.6' }), 'xai-grok')],
    ['detect: custom z.ai url', () => assert.strictEqual(autoDetect({ ...STALE, chat_completion_source: 'custom', custom_url: 'https://api.z.ai/v1', custom_model: 'glm-5.3' }), 'zai-glm')],

    // ---- registry hygiene ----
    ['every profile id is unique', () => {
        const ids = profiles.map(p => p.id);
        assert.strictEqual(new Set(ids).size, ids.length);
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
