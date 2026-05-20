import { eventSource, event_types, saveSettingsDebounced } from '../../../../script.js';
import { extension_settings, renderExtensionTemplateAsync } from '../../../extensions.js';
import { oai_settings } from '../../../openai.js';
import { profiles, parseSimpleYaml } from './profiles.js';

const MODULE_NAME = 'reasoning_profiles';
const EXTENSION_FOLDER = 'SillyTavern-ReasoningProfiles';

const defaultSettings = {
    enabled: false,
    profileId: profiles[0]?.id ?? null,
    autodetect: true,
    values: {},
};

// ---- Settings ----

function loadSettings() {
    if (!extension_settings[MODULE_NAME]) {
        extension_settings[MODULE_NAME] = structuredClone(defaultSettings);
    }
    const settings = extension_settings[MODULE_NAME];
    for (const [key, value] of Object.entries(defaultSettings)) {
        if (settings[key] === undefined) {
            settings[key] = structuredClone(value);
        }
    }
    // Seed per-profile defaults for any profile missing values
    for (const profile of profiles) {
        if (!settings.values[profile.id]) {
            settings.values[profile.id] = {};
        }
        for (const control of profile.controls) {
            if (settings.values[profile.id][control.key] === undefined) {
                settings.values[profile.id][control.key] = control.default;
            }
        }
    }
}

function currentProfile() {
    const settings = extension_settings[MODULE_NAME];
    return profiles.find((p) => p.id === settings.profileId) ?? profiles[0];
}

// ---- Hook ----
//
// The SillyTavern backend at src/endpoints/backends/chat-completions.js
// builds its upstream request body from a whitelist of fields (messages,
// model, temperature, max_tokens, stream, ...). Arbitrary keys written
// directly to generate_data get dropped. The only supported injection
// path for arbitrary fields on the Custom provider is
// `custom_include_body` - a YAML string the backend parses and merges
// into bodyParams before sending.
//
// So the listener runs the profile's apply() on a fresh patch object,
// then merges that patch into whatever the user already has in
// custom_include_body, serializes the result as JSON (valid YAML), and
// writes it back. This way:
//   - The profile's fields always reach the upstream.
//   - Anything the user manually added to custom_include_body is
//     preserved (profile keys win on conflict since they're the more
//     specific config).
//
// Scope note: v1 only supports the Custom provider source. Other
// providers (Claude, ZAI, Moonshot, NanoGPT, etc.) have their own
// baked-in reasoning handling and don't forward arbitrary body fields
// - they'd need per-provider backend changes to accept injection.

// Sentinel keys a profile's apply() can write to in addition to body fields.
// They are stripped from the body patch before serialization and routed to
// custom_include_headers and custom_exclude_body respectively.
const SENTINEL_HEADERS = '$$_headers';
const SENTINEL_EXCLUDE = '$$_exclude';

function parseYamlArray(input) {
    if (!input || typeof input !== 'string') return [];
    const trimmed = input.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            return Array.isArray(parsed) ? parsed.map(String) : [];
        } catch { /* fall through */ }
    }
    return trimmed.split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith('-'))
        .map((line) => line.slice(1).trim())
        .filter(Boolean);
}

eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, (generate_data) => {
    try {
        const settings = extension_settings[MODULE_NAME];
        if (!settings?.enabled) return;
        const profile = profiles.find((p) => p.id === settings.profileId);
        if (!profile) return;

        const source = generate_data.chat_completion_source;
        if (source !== 'custom') {
            console.debug(`[${MODULE_NAME}] skipping injection: source is '${source}', only 'custom' is supported in v1`);
            return;
        }

        const stored = settings.values[profile.id] ?? {};
        const values = typeof profile.normalize === 'function' ? profile.normalize(stored) : stored;

        // Build the patch by running apply on a fresh empty object
        const patch = {};
        profile.apply(patch, values, { source, model: generate_data.model });

        if (!patch || Object.keys(patch).length === 0) {
            return;
        }

        // Extract sentinels before serializing the body
        const extraHeaders = patch[SENTINEL_HEADERS];
        const extraExclude = patch[SENTINEL_EXCLUDE];
        delete patch[SENTINEL_HEADERS];
        delete patch[SENTINEL_EXCLUDE];

        // Body: merge patch into existing custom_include_body YAML (profile wins)
        if (Object.keys(patch).length) {
            const existing = parseSimpleYaml(generate_data.custom_include_body || '');
            const merged = { ...existing, ...patch };
            generate_data.custom_include_body = JSON.stringify(merged, null, 2);
        }

        // Headers: merge into custom_include_headers (profile wins on conflict)
        if (extraHeaders && typeof extraHeaders === 'object' && Object.keys(extraHeaders).length) {
            const existing = parseSimpleYaml(generate_data.custom_include_headers || '');
            const merged = { ...existing, ...extraHeaders };
            generate_data.custom_include_headers = JSON.stringify(merged, null, 2);
        }

        // Exclude: union into custom_exclude_body (de-duped)
        if (Array.isArray(extraExclude) && extraExclude.length) {
            const existing = parseYamlArray(generate_data.custom_exclude_body || '');
            const merged = Array.from(new Set([...existing, ...extraExclude.map(String)]));
            generate_data.custom_exclude_body = JSON.stringify(merged, null, 2);
        }
    } catch (error) {
        console.warn(`[${MODULE_NAME}] apply failed, leaving request unchanged:`, error);
    }
});

// ---- UI rendering ----

function renderControls() {
    const $mount = $('#rp_controls_mount');
    $mount.empty();

    const profile = currentProfile();
    if (!profile) return;

    $('#rp_profile_description small').text(profile.description || '');

    const settings = extension_settings[MODULE_NAME];
    const values = settings.values[profile.id] || {};

    for (const control of profile.controls) {
        const currentValue = values[control.key] ?? control.default;
        const inputId = `rp_ctrl_${control.key}`;
        const $row = $('<div class="rp-control" style="margin-top: 8px;"></div>');

        if (control.type === 'toggle') {
            const $label = $('<label class="checkbox_label"></label>');
            const $input = $(`<input type="checkbox" id="${inputId}">`);
            $input.prop('checked', !!currentValue);
            $input.on('change', function () {
                settings.values[profile.id][control.key] = $(this).prop('checked');
                saveSettingsDebounced();
                applyNormalizationToUI(profile);
                updatePreview();
            });
            $label.append($input).append(`<span>${escapeHtml(control.label)}</span>`);
            $row.append($label);
        } else if (control.type === 'select') {
            $row.append(`<label for="${inputId}">${escapeHtml(control.label)}</label>`);
            const $input = $(`<select id="${inputId}" class="text_pole"></select>`);
            for (const option of control.options || []) {
                const $opt = $(`<option value="${escapeHtml(option)}">${escapeHtml(option)}</option>`);
                if (option === currentValue) $opt.attr('selected', 'selected');
                $input.append($opt);
            }
            $input.on('change', function () {
                settings.values[profile.id][control.key] = String($(this).val());
                saveSettingsDebounced();
                applyNormalizationToUI(profile);
                updatePreview();
            });
            $row.append($input);
        } else if (control.type === 'number') {
            $row.append(`<label for="${inputId}">${escapeHtml(control.label)}</label>`);
            const $input = $(`<input type="number" id="${inputId}" class="text_pole">`);
            if (control.min !== undefined) $input.attr('min', control.min);
            if (control.max !== undefined) $input.attr('max', control.max);
            if (control.step !== undefined) $input.attr('step', control.step);
            $input.val(Number(currentValue));
            $input.on('change input', function () {
                const parsed = Number($(this).val());
                settings.values[profile.id][control.key] = Number.isFinite(parsed) ? parsed : control.default;
                saveSettingsDebounced();
                updatePreview();
            });
            $row.append($input);
        } else if (control.type === 'text') {
            $row.append(`<label for="${inputId}">${escapeHtml(control.label)}</label>`);
            const $input = $(`<textarea id="${inputId}" class="text_pole" rows="4"></textarea>`);
            if (control.placeholder) $input.attr('placeholder', control.placeholder);
            $input.val(String(currentValue ?? ''));
            $input.on('input', function () {
                settings.values[profile.id][control.key] = String($(this).val());
                saveSettingsDebounced();
                updatePreview();
            });
            $row.append($input);
        }
        $mount.append($row);
    }
    applyNormalizationToUI(profile);
    updatePreview();
}

/**
 * If the profile has a normalize function, run it against current values and
 * reflect any changes back into the UI. Used to visually clamp invalid combos
 * (e.g. BytePlus thinking=off forcing effort=minimal).
 */
function applyNormalizationToUI(profile) {
    if (typeof profile.normalize !== 'function') return;
    const settings = extension_settings[MODULE_NAME];
    const stored = settings.values[profile.id] || {};
    const normalized = profile.normalize(stored);
    let changed = false;
    for (const key of Object.keys(normalized)) {
        if (stored[key] !== normalized[key]) {
            stored[key] = normalized[key];
            changed = true;
            const $el = $(`#rp_ctrl_${key}`);
            if ($el.length) {
                if ($el.is(':checkbox')) {
                    $el.prop('checked', !!normalized[key]);
                } else {
                    $el.val(normalized[key]);
                }
            }
        }
    }
    if (changed) saveSettingsDebounced();
}

function updatePreview() {
    const profile = currentProfile();
    if (!profile) return;
    const settings = extension_settings[MODULE_NAME];
    const stored = settings.values[profile.id] || {};
    const values = typeof profile.normalize === 'function' ? profile.normalize(stored) : stored;
    const dummy = {};
    try {
        profile.apply(dummy, values, { source: oai_settings?.chat_completion_source, model: '' });
        $('#rp_preview_body').text(JSON.stringify(dummy, null, 2));
    } catch (error) {
        $('#rp_preview_body').text(`// apply error: ${error?.message ?? error}`);
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    }[c]));
}

// ---- Auto-detect ----

function tryAutoDetect({ silent = false } = {}) {
    const settings = extension_settings[MODULE_NAME];
    if (!settings?.autodetect) return;
    for (const profile of profiles) {
        if (typeof profile.detect !== 'function') continue;
        try {
            if (profile.detect(oai_settings)) {
                if (settings.profileId !== profile.id) {
                    settings.profileId = profile.id;
                    saveSettingsDebounced();
                    $('#rp_profile_id').val(profile.id);
                    renderControls();
                    if (!silent && typeof toastr !== 'undefined') {
                        toastr.info(`Selected reasoning profile: ${profile.displayName}`, 'Reasoning Profiles');
                    }
                }
                return;
            }
        } catch (error) {
            console.warn(`[${MODULE_NAME}] detect for ${profile.id} threw:`, error);
        }
    }
}

// ---- Init ----

jQuery(async () => {
    loadSettings();

    const settingsHtml = await renderExtensionTemplateAsync(`third-party/${EXTENSION_FOLDER}`, 'settings');
    $('#extensions_settings').append(settingsHtml);

    const settings = extension_settings[MODULE_NAME];

    // Populate profile select
    const $select = $('#rp_profile_id');
    for (const profile of profiles) {
        $select.append(`<option value="${escapeHtml(profile.id)}">${escapeHtml(profile.displayName)}</option>`);
    }

    // Initial control values
    $('#rp_enabled').prop('checked', !!settings.enabled);
    $('#rp_autodetect').prop('checked', !!settings.autodetect);
    $select.val(settings.profileId);

    // Wire up events
    $('#rp_enabled').on('change', function () {
        settings.enabled = !!$(this).prop('checked');
        saveSettingsDebounced();
    });
    $('#rp_autodetect').on('change', function () {
        settings.autodetect = !!$(this).prop('checked');
        saveSettingsDebounced();
        if (settings.autodetect) tryAutoDetect();
    });
    $select.on('change', function () {
        settings.profileId = String($(this).val());
        saveSettingsDebounced();
        renderControls();
    });

    // Initial render
    renderControls();

    // Seed auto-detect silently on first boot so the right profile is
    // preselected without flashing a toast at every page load
    tryAutoDetect({ silent: true });

    // Listen for provider / model changes
    eventSource.on(event_types.CHATCOMPLETION_SOURCE_CHANGED, () => tryAutoDetect());
    eventSource.on(event_types.CHATCOMPLETION_MODEL_CHANGED, () => tryAutoDetect());

    console.log(`[${MODULE_NAME}] Loaded. Enabled: ${settings.enabled}, Profile: ${settings.profileId}, Auto-detect: ${settings.autodetect}`);
});
