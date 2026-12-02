import { isGenerating } from '../../../../script.js';
import { SECRET_KEYS, secret_state } from '../../../secrets.js';
import { applyRepairs, parseDictionary, scan } from './repair.mjs';
import { connectionProfiles, request, suggest } from './api.mjs';

const NAME = 'st-language-repair';
const DEFAULTS = { mode: 'st', stProfile: '', url: '', secret: '', model: '', temperature: '', language: 'vi', context: 8 };
const SETTINGS = { mode: 'mode', stProfile: 'st-profile', url: 'url', secret: 'secret', model: 'model', temperature: 'temperature', language: 'language', context: 'context' };
const ctx = () => SillyTavern.getContext();
const field = id => document.getElementById('lr-' + id);
const chatRoot = () => document.getElementById('chat');
const dictionaries = new Map();
const undoHistory = new WeakMap();
const automaticQueue = [];
let review;
let busy = false;
let queueTimer;

function settings() {
    return ctx().extensionSettings[NAME] ??= { config: { ...DEFAULTS }, profiles: [], active: '', ignored: '', names: '', auto: false };
}

function setStatus(message) {
    field('settings-status').textContent = message;
}

function options(select, rows, chosen, placeholder) {
    select.replaceChildren(new Option(placeholder, ''), ...rows.map(row => new Option(row.name, row.id)));
    if (chosen && !rows.some(row => row.id === chosen)) {
        select.add(new Option('Unavailable · select another option', chosen));
    }
    select.value = chosen;
}

function refreshConnections() {
    const context = ctx();
    const config = settings().config;
    options(field('st-profile'), connectionProfiles(context), config.stProfile, 'Select a connection profile');
    const keys = secret_state[SECRET_KEYS.CUSTOM];
    const savedKeys = Array.isArray(keys) ? keys.map(key => ({ id: key.id, name: key.label })) : [];
    options(field('secret'), savedKeys, config.secret, 'No saved key selected');
}

function updateConnectionFields() {
    const isCustom = field('mode').value === 'custom';
    field('st-fields').hidden = isCustom;
    field('custom-fields').hidden = !isCustom;
    field('model').placeholder = isCustom ? 'Provider model ID' : 'Use connection profile model';
    field('temperature').placeholder = isCustom ? 'Default 0.2' : 'Use preset default';
}

function renderSettings() {
    const data = settings();
    options(field('profiles'), data.profiles, data.active, 'Working settings');
    field('profile-name').value = data.profiles.find(profile => profile.id === data.active)?.name ?? '';
    field('profile-delete').disabled = !data.active;
    for (const [key, id] of Object.entries(SETTINGS)) field(id).value = data.config[key];
    field('ignored').value = data.ignored;
    field('names').value = data.names ?? '';
    field('auto').checked = data.auto;
    refreshConnections();
    updateConnectionFields();
}

function currentConfig() {
    const data = settings();
    return { ...data.config, ignored: data.ignored, key: field('key').value.trim() };
}

function scanConfig(config) {
    const context = ctx();
    const group = context.groups?.find(group => String(group.id) === String(context.groupId));
    const members = new Set(group?.members ?? []);
    const protectedNames = [
        context.name1,
        context.name2,
        context.characters?.[context.characterId]?.name,
        ...(members.size ? (context.characters ?? []).filter(character => members.has(character?.avatar)).map(character => character.name) : []),
        ...context.chat.filter(message => !message.is_system).map(message => message.name),
        ...(settings().names ?? '').split(/[\r\n,]+/),
    ].filter(name => typeof name === 'string' && name);
    return { ...config, protectedNames };
}

function storeSettings() {
    ctx().saveSettingsDebounced();
}

function errorText(error) {
    const summary = String(error?.cause?.message || error?.message || error);
    const key = field('key')?.value.trim();
    return (key ? summary.replaceAll(key, '[redacted]') : summary).slice(0, 350);
}

function dictionary(language) {
    if (!dictionaries.has(language)) {
        const url = new URL('./words/' + language + '.txt', import.meta.url);
        const load = fetch(url).then(response => {
            if (!response.ok) throw new Error('Local dictionary could not be loaded (' + response.status + ').');
            return response.text();
        }).then(text => {
            const words = parseDictionary(text, language);
            if (words.size < 1000) throw new Error('Local dictionary is missing or incomplete.');
            return words;
        }).catch(error => {
            dictionaries.delete(language);
            throw error;
        });
        dictionaries.set(language, load);
    }
    return dictionaries.get(language);
}

function snapshot(index) {
    const context = ctx();
    const message = context.chat[index];
    const chatId = context.getCurrentChatId();
    if (!chatId || !message || message.is_user || message.is_system || typeof message.mes !== 'string' || !message.mes.trim()) {
        return null;
    }
    return { chatId, index, message, swipe: message.swipe_id, text: message.mes };
}

function isCurrent(source) {
    const context = ctx();
    return source.chatId === context.getCurrentChatId() && context.chat[source.index] === source.message &&
        source.swipe === source.message.swipe_id && source.text === source.message.mes;
}

function editable() {
    return !isGenerating() && !chatRoot()?.querySelector('.edit_textarea');
}

function undoFor(source) {
    const undo = undoHistory.get(source.message)?.get(source.swipe);
    return undo?.after === source.text ? undo : null;
}

async function writeMessage(source, next, displayText) {
    if (!isCurrent(source) || !editable()) throw new Error('The chat, swipe, or reply changed. Scan it again once editing or generation ends.');
    const context = ctx();
    const message = source.message;
    const previousDisplay = message.extra?.display_text;
    message.mes = next;
    if (Array.isArray(message.swipes) && Number.isInteger(source.swipe)) message.swipes[source.swipe] = next;
    if (message.extra) delete message.extra.display_text;
    if (displayText !== undefined) (message.extra ??= {}).display_text = displayText;
    context.chatMetadata.tainted = true;
    context.updateMessageBlock(source.index, message);
    await context.saveChat();
    if (ctx().getCurrentChatId() === source.chatId && ctx().chat[source.index] === message && message.mes === next) {
        // Let translations and other message listeners refresh their derived output.
        try {
            await context.eventSource.emit(context.eventTypes.MESSAGE_UPDATED, source.index);
        } catch (error) {
            console.warn('[Language Repair] Message update listener failed', error);
        }
    }
    return previousDisplay;
}

async function commit(source, repairs) {
    const next = applyRepairs(source.text, repairs);
    if (next === source.text) return;
    const previousDisplay = await writeMessage(source, next);
    let history = undoHistory.get(source.message);
    if (!history) undoHistory.set(source.message, history = new Map());
    history.set(source.swipe, { before: source.text, after: next, previousDisplay });
}

function buildReview() {
    const dialog = document.createElement('dialog');
    dialog.id = 'lr-review';
    dialog.setAttribute('aria-labelledby', 'lr-review-title');
    dialog.innerHTML = '<header><h3 id="lr-review-title">Language Repair</h3><button type="button" class="menu_button" id="lr-close" aria-label="Close">×</button></header>' +
        '<p id="lr-review-status" role="status"></p><div id="lr-results"></div>' +
        '<div class="lr-actions"><button type="button" class="menu_button" id="lr-suggest" hidden>Suggest repairs</button>' +
        '<button type="button" class="menu_button" id="lr-apply" hidden>Apply selected</button>' +
        '<button type="button" class="menu_button" id="lr-undo" hidden>Undo last repair</button></div>';
    document.body.append(dialog);
    field('close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        if (!dialog.open) review = null;
        wakeQueue();
    });
    return dialog;
}

const reviewStatus = message => { field('review-status').textContent = message; };

function renderHits(active, proposed = false) {
    const list = field('results');
    const key = proposed ? 'repairs' : 'hits';
    list.replaceChildren();
    for (const hit of active[key]) {
        const row = document.createElement('div');
        row.className = 'lr-hit';
        const content = document.createElement(proposed ? 'label' : 'div');
        content.className = 'lr-hit-content';
        if (proposed) {
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = true;
            checkbox.value = hit.id;
            content.append(checkbox, ' ');
        }
        const mark = document.createElement('mark');
        mark.textContent = hit.text;
        content.append(hit.left, mark, hit.right);
        const info = document.createElement('small');
        info.textContent = proposed ? 'Replace with: ' + hit.replacement : hit.reasons.join(' · ');
        content.append(info);

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'menu_button lr-remove';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', 'Remove from review: ' + hit.text);
        remove.addEventListener('click', () => {
            if (busy || review !== active) return;
            const next = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector('.lr-remove');
            active[key] = active[key].filter(item => item.id !== hit.id);
            row.remove();

            const remaining = active[key].length;
            field(proposed ? 'apply' : 'suggest').hidden = remaining === 0;
            const itemLabel = proposed ? 'suggestion' : 'flagged phrase';
            reviewStatus(remaining
                ? remaining + ' ' + itemLabel + (remaining === 1 ? ' remains.' : 's remain.')
                : 'No ' + itemLabel + 's left to review.');
            (next ?? field('close')).focus();
        });
        row.append(content, remove);
        list.append(row);
    }
}

async function openReview(index) {
    if (busy || field('review').open) {
        setStatus('Language Repair is already working on a reply.');
        globalThis.toastr?.info('Language Repair is already working on a reply.');
        return;
    }
    const source = snapshot(index);
    if (!source || !editable()) {
        setStatus('Open an AI reply in a saved chat and wait for generation or editing to finish.');
        globalThis.toastr?.info('Open an AI reply and wait for generation or editing to finish.', 'Language Repair');
        return;
    }
    const config = scanConfig(currentConfig());
    const active = review = { source, config, hits: [], repairs: [] };
    field('results').replaceChildren();
    field('suggest').hidden = true;
    field('apply').hidden = true;
    field('undo').hidden = !undoFor(source);
    field('review').showModal();
    reviewStatus('Scanning this reply locally…');
    try {
        active.hits = scan(source.text, await dictionary(config.language), config);
        if (review !== active) return;
        renderHits(active);
        field('suggest').hidden = !active.hits.length;
        reviewStatus(active.hits.length
            ? active.hits.length + ' flagged phrase(s). No API request has been made.'
            : 'No suspicious words found.');
    } catch (error) {
        if (review === active) reviewStatus(errorText(error));
    }
}

async function withReview(action) {
    const active = review;
    if (!active || busy) return;
    busy = true;
    for (const id of ['suggest', 'apply', 'undo']) field(id).disabled = true;
    field('results').inert = true;
    try {
        if (!isCurrent(active.source) || !editable()) throw new Error('This reply changed or is being edited. Close and scan again.');
        await action(active);
    } catch (error) {
        if (review === active) reviewStatus(errorText(error));
    } finally {
        busy = false;
        for (const id of ['suggest', 'apply', 'undo']) field(id).disabled = false;
        field('results').inert = false;
        wakeQueue();
    }
}

function bindReview() {
    field('suggest').addEventListener('click', () => void withReview(async active => {
        active.repairs = await suggest(ctx(), active.config, active.hits, (batch, total) => {
            if (review !== active || !isCurrent(active.source)) throw new Error('The reply changed or the review was closed.');
            reviewStatus('Requesting suggestions ' + batch + '/' + total + '…');
        });
        if (review !== active) return;
        if (!isCurrent(active.source)) throw new Error('This reply changed. Close and scan again.');
        field('suggest').hidden = true;
        field('apply').hidden = !active.repairs.length;
        renderHits(active, true);
        reviewStatus(active.repairs.length ? 'Select the suggestions to apply to this reply.' : 'The model found no edits it could apply.');
    }));

    field('apply').addEventListener('click', () => void withReview(async active => {
        const checked = new Set(Array.from(field('results').querySelectorAll('input:checked'), input => Number(input.value)));
        const selected = active.repairs.filter(repair => checked.has(repair.id));
        if (!selected.length) return reviewStatus('Select at least one suggestion.');
        await commit(active.source, selected);
        field('review').close();
        globalThis.toastr?.success(selected.length + ' phrase(s) repaired.', 'Language Repair');
    }));

    field('undo').addEventListener('click', () => void withReview(async active => {
        const undo = undoFor(active.source);
        if (!undo) throw new Error('There is no matching repair to undo for this swipe.');
        await writeMessage(active.source, undo.before, undo.previousDisplay);
        undoHistory.get(active.source.message)?.delete(active.source.swipe);
        field('review').close();
        globalThis.toastr?.success('Original reply restored.', 'Language Repair');
    }));
}

function addMessageButton(element) {
    if (!element.matches('.mes[mesid]') || element.getAttribute('is_user') === 'true') return;
    const menu = element.querySelector('.extraMesButtons');
    if (!menu || menu.querySelector('.lr-message-action')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mes_button lr-message-action fa-solid fa-spell-check';
    button.title = 'Language Repair · scan this reply';
    button.setAttribute('aria-label', button.title);
    menu.append(button);
}

function wakeQueue() {
    if (queueTimer || !automaticQueue.length || busy || field('review').open) return;
    queueTimer = setTimeout(() => {
        queueTimer = undefined;
        void runAutomatic();
    }, 350);
}

async function runAutomatic() {
    if (busy || field('review').open) return;
    if (!editable()) {
        wakeQueue();
        return;
    }
    const source = automaticQueue.shift();
    if (!source) return;
    if (!settings().auto || !isCurrent(source)) {
        wakeQueue();
        return;
    }
    const config = scanConfig(currentConfig());
    busy = true;
    try {
        if (!source.repairs) {
            const hits = scan(source.text, await dictionary(config.language), config);
            if (!hits.length || !isCurrent(source) || !settings().auto) return;
            source.repairs = await suggest(ctx(), config, hits, () => {
                if (!isCurrent(source) || !settings().auto) throw new Error('Automatic repair was canceled.');
            });
        }
        if (settings().auto && source.repairs.length && isCurrent(source)) {
            if (!editable()) {
                automaticQueue.unshift(source);
                return;
            }
            const repairs = source.repairs;
            await commit(source, repairs);
            setStatus('Automatically repaired ' + repairs.length + ' phrase(s) in a reply.');
        }
    } catch (error) {
        if (settings().auto && isCurrent(source)) {
            setStatus('Automatic repair: ' + errorText(error));
            globalThis.toastr?.warning(errorText(error), 'Language Repair', { escapeHtml: true });
        }
    } finally {
        busy = false;
        wakeQueue();
    }
}

function bindSettings() {
    for (const [key, id] of Object.entries(SETTINGS)) {
        field(id).addEventListener('change', () => {
            const input = field(id);
            if (key === 'context' && !input.checkValidity()) input.value = settings().config.context;
            const value = key === 'context' ? Number(input.value || DEFAULTS.context) : input.value.trim();
            settings().config[key] = value;
            if (key === 'url' || key === 'mode') field('key').value = '';
            updateConnectionFields();
            storeSettings();
        });
    }
    field('ignored').addEventListener('input', () => {
        settings().ignored = field('ignored').value;
        storeSettings();
    });
    field('names').addEventListener('input', () => {
        settings().names = field('names').value;
        storeSettings();
    });
    field('auto').addEventListener('change', () => {
        settings().auto = field('auto').checked;
        if (!settings().auto) automaticQueue.length = 0;
        storeSettings();
    });
    field('profiles').addEventListener('change', () => {
        const data = settings();
        data.active = field('profiles').value;
        const profile = data.profiles.find(row => row.id === data.active);
        if (profile) data.config = { ...DEFAULTS, ...profile.config };
        field('key').value = '';
        renderSettings();
        storeSettings();
    });
    field('profile-save').addEventListener('click', () => {
        const name = field('profile-name').value.trim();
        if (!name) return setStatus('Enter a name for the repair profile.');
        const data = settings();
        const previous = data.profiles.find(row => row.name.toLowerCase() === name.toLowerCase());
        const profile = { id: previous?.id ?? Date.now().toString(36) + Math.random().toString(36).slice(2), name, config: { ...data.config } };
        if (previous) data.profiles[data.profiles.indexOf(previous)] = profile;
        else data.profiles.push(profile);
        data.active = profile.id;
        renderSettings();
        storeSettings();
        setStatus('Saved repair profile ' + name + '.');
    });
    field('profile-delete').addEventListener('click', () => {
        const data = settings();
        data.profiles = data.profiles.filter(profile => profile.id !== data.active);
        data.active = '';
        renderSettings();
        storeSettings();
        setStatus('Removed saved repair profile. The current settings are still active.');
    });
    field('st-profile').addEventListener('focus', refreshConnections);
    field('secret').addEventListener('focus', refreshConnections);
    field('latest').addEventListener('click', () => {
        const index = ctx().chat.findLastIndex(message => !message.is_user && !message.is_system && message.mes?.trim());
        void openReview(index);
    });
    field('test').addEventListener('click', async () => {
        const button = field('test');
        button.disabled = true;
        setStatus('Testing connection…');
        try {
            await request(ctx(), currentConfig(), [{ role: 'user', content: 'Reply with only OK.' }], 128);
            setStatus('Connection returned a reply.');
        } catch (error) {
            setStatus(errorText(error));
        } finally {
            button.disabled = false;
        }
    });
}

function bindChat() {
    const chat = chatRoot();
    const { eventSource, eventTypes } = ctx();
    chat.querySelectorAll('.mes[mesid]').forEach(addMessageButton);
    new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (!(node instanceof Element)) continue;
                addMessageButton(node);
                node.querySelectorAll('.mes[mesid]').forEach(addMessageButton);
            }
        }
    }).observe(chat, { childList: true, subtree: true });
    chat.addEventListener('click', event => {
        const action = event.target.closest('.lr-message-action');
        if (action) void openReview(Number(action.closest('.mes').getAttribute('mesid')));
    });
    eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, (index, type) => {
        if (!settings().auto || ['first_message', 'impersonate', 'quiet'].includes(type)) return;
        const source = snapshot(Number(index));
        if (source && !automaticQueue.some(entry => entry.message === source.message && entry.text === source.text && entry.swipe === source.swipe)) {
            automaticQueue.push(source);
            wakeQueue();
        }
    });
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        automaticQueue.length = 0;
        if (field('review').open) field('review').close();
    });
}

globalThis.jQuery(async () => {
    try {
        const response = await fetch(new URL('./settings.html', import.meta.url));
        if (!response.ok) throw new Error('Settings UI could not be loaded (' + response.status + ').');
        document.querySelector('#extensions_settings2, #extensions_settings').insertAdjacentHTML('beforeend', await response.text());
        buildReview();
        renderSettings();
        bindSettings();
        bindReview();
        bindChat();
    } catch (error) {
        console.error('[Language Repair] Initialization failed', error);
        globalThis.toastr?.error(errorText(error), 'Language Repair', { escapeHtml: true });
    }
});
