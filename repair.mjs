const SYLLABLE = /(?:\p{Script=Latin}\p{M}*)+(?:['’](?:\p{Script=Latin}\p{M}*)+)*|(?:(?!\p{Script=Latin})\p{L}\p{M}*)+/gu;
const LATIN = /^\p{Script=Latin}/u;
const LEFT_WORD = /[\p{Script=Latin}\p{M}]/u;
const HTML_TAG = /<(\/?)([a-z][\w-]*(?::[\w-]+)?)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'<>])*?>/iy;
const BRACKET_TAG = /\[([a-z][\w-]*)(?:=[^\]\r\n]*)?\]/iy;
const HTML_VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const HTML_BLOCK = new Set('article aside audio blockquote body button canvas code div em figure footer form h1 h2 h3 h4 h5 h6 head header html iframe li main nav ol p pre script section span strong style table tbody td template textarea th tr ul video'.split(' '));
const ROLEPLAY_BLOCK = new Set(['tracker', 'think', 'thinking', 'reasoning', 'in']);
const LITERAL = /(?:https?:\/\/|www\.)[^\s<>()\[\]{}]+|[a-z\d._%+-]+@[a-z\d.-]+\.[a-z]{2,}|\b[a-z]+\d[\w-]*|&(?:#x?[a-f\d]+|[a-z][a-z\d]*);|\\[^\r\n]/iy;
const REGEX = /\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[dgimsuvy]*(?![\p{L}\p{N}/])/uy;
const STRUCTURAL_LINE = /^(?:[ \t]*(?:find[ -]?regex|replace(?:ment| with)?|regex(?: pattern)?)\s*:|[ \t]*\/[a-z][\w-]*(?:\s+[\w-]+=))/i;

export function normalizeWord(word) {
    return word.normalize('NFC').toLowerCase().replaceAll('’', "'");
}

export function parseDictionary(text, language) {
    const words = new Set(text.trim().split(/\s+/u).map(normalizeWord));
    if (language === 'vi') {
        // Accept both khoẻ/khỏe and hoà/hòa.
        for (const word of [...words]) {
            const alternate = word.normalize('NFD').replace(/(o[ae]|uy)([\u0300\u0301\u0303\u0309\u0323])(?![a-z\p{M}])/u,
                (_, pair, tone) => pair[0] + tone + pair[1]).normalize('NFC');
            words.add(alternate);
        }
    }
    return words;
}

function matchAt(pattern, text, index) {
    pattern.lastIndex = index;
    return pattern.exec(text);
}

function balancedEnd(text, start, escaped = false) {
    const stack = [];
    let quote = '';
    for (let index = start; index < text.length; index++) {
        let char = text[index];
        if (char === '\\' && index + 1 < text.length) {
            char = text[++index];
            if (!escaped || quote || !'[]{}'.includes(char)) continue;
        }
        if (quote) {
            if (char === quote) quote = '';
            continue;
        }
        if (char === '"' && stack.at(-1) === '}') {
            quote = char;
            continue;
        }
        if (char === '[' || char === '{') stack.push(char === '[' ? ']' : '}');
        else if (char === stack.at(-1)) {
            stack.pop();
            if (!stack.length) return index + 1;
        }
    }
    return text.length;
}

function htmlEnd(text, opening) {
    const name = opening[2].split(':')[0].toLowerCase();
    const start = opening.index + opening[0].length;
    if (opening[1] || HTML_VOID.has(name) || opening[0].endsWith('/>')) return start;
    if (['script', 'style', 'textarea', 'title'].includes(name)) {
        const endTag = new RegExp('</' + name + '\\s*>', 'gi');
        endTag.lastIndex = start;
        return endTag.exec(text) ? endTag.lastIndex : text.length;
    }
    let depth = 1;
    for (let cursor = start; cursor < text.length;) {
        const next = text.indexOf('<', cursor);
        if (next < 0) break;
        cursor = next + 1;
        if (text.startsWith('<!--', next)) {
            const commentEnd = text.indexOf('-->', next + 4);
            cursor = commentEnd < 0 ? text.length : commentEnd + 3;
            continue;
        }
        const tag = matchAt(HTML_TAG, text, next);
        if (!tag) continue;
        cursor = next + tag[0].length;
        const tagName = tag[2].split(':')[0].toLowerCase();
        if (tagName === name) {
            if (tag[1]) depth--;
            else if (!tag[0].endsWith('/>')) depth++;
            if (!depth) return cursor;
        } else if (!tag[1] && ['script', 'style', 'textarea', 'title'].includes(tagName)) {
            cursor = htmlEnd(text, tag);
        }
    }
    return HTML_BLOCK.has(name) || ROLEPLAY_BLOCK.has(name) ? text.length : start;
}

function bracketEnd(text, index) {
    const tag = matchAt(BRACKET_TAG, text, index);
    if (tag) {
        const name = tag[1].toLowerCase();
        const pair = new RegExp('\\[(\\/?)(?:' + name + ')(?:=[^\\]\\r\\n]*)?\\]', 'gi');
        pair.lastIndex = index + tag[0].length;
        let depth = 1;
        for (let next = pair.exec(text); next; next = pair.exec(text)) {
            depth += next[1] ? -1 : 1;
            if (!depth) return pair.lastIndex;
        }
        if (ROLEPLAY_BLOCK.has(name)) return text.length;
    }
    const end = balancedEnd(text, index);
    if (text[end] !== '(') return end;
    // Markdown link target. Its label is already protected by the square brackets.
    let depth = 1;
    for (let cursor = end + 1; cursor < text.length; cursor++) {
        if (text[cursor] === '\\') cursor++;
        else if (text[cursor] === '(') depth++;
        else if (text[cursor] === ')' && --depth === 0) return cursor + 1;
    }
    return text.length;
}

function protectedEnd(text, index) {
    const char = text[index];
    if (index === 0 || /[\n\r]/.test(text[index - 1])) {
        const lineEnd = text.indexOf('\n', index);
        const end = lineEnd < 0 ? text.length : lineEnd;
        const line = text.slice(index, end);
        const fence = line.match(/^[ \t]{0,3}((?:\x60{3,}|~{3,}))/);
        if (fence) {
            const close = new RegExp('^[ \\t]{0,3}' + fence[1][0] + '{' + fence[1].length + ',}[ \\t]*\\r?$', 'gm');
            close.lastIndex = end + 1;
            return close.exec(text) ? close.lastIndex : text.length;
        }
        if (STRUCTURAL_LINE.test(line)) return end;
    }
    if (char === '[') return bracketEnd(text, index);
    if (char === '{') return balancedEnd(text, index);
    if (char === '\\' && (text[index + 1] === '[' || text[index + 1] === '{')) {
        return balancedEnd(text, index + 1, true);
    }
    if (char === '\x60') {
        let cursor = index;
        while (text[cursor] === '\x60') cursor++;
        const ticks = text.slice(index, cursor);
        for (let close = text.indexOf(ticks, cursor); close >= 0; close = text.indexOf(ticks, close + 1)) {
            if (text[close - 1] !== '\x60' && text[close + ticks.length] !== '\x60') return close + ticks.length;
        }
        return text.length;
    }
    if (char === '<') {
        const special = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>'], ['<!', '>']]
            .find(([open]) => text.startsWith(open, index));
        if (special) {
            const close = text.indexOf(special[1], index + special[0].length);
            return close < 0 ? text.length : close + special[1].length;
        }
        const tag = matchAt(HTML_TAG, text, index);
        if (tag) return htmlEnd(text, tag);
        // Protect angle-bracket payloads and incomplete tags.
        const close = text.indexOf('>', index + 1);
        if (close >= 0) return close + 1;
        if (text[index + 1] && !/\s/.test(text[index + 1])) return text.length;
    }
    if (char === '/' && (index === 0 || /[\s=:([{]/.test(text[index - 1]))) {
        const regex = matchAt(REGEX, text, index);
        if (regex) return index + regex[0].length;
    }
    const literal = matchAt(LITERAL, text, index);
    return literal ? index + literal[0].length : index;
}

export function plainRanges(text) {
    const ranges = [];
    let start = 0;
    for (let index = 0; index < text.length;) {
        const end = protectedEnd(text, index);
        if (end > index) {
            if (index > start) ranges.push([start, index]);
            start = end;
            index = end;
        } else index++;
    }
    if (start < text.length) ranges.push([start, text.length]);
    return ranges;
}

const NAME_WORD = /\p{Script=Latin}|\p{N}/u;
const NAME_EDGE = '[\\p{Script=Latin}\\p{M}\\p{N}_]';
const CAPITALIZED_WORD = "(?=\\p{Script=Latin})\\p{Lu}\\p{M}*(?:\\p{Script=Latin}\\p{M}*)*(?:[-'’](?:\\p{Script=Latin}\\p{M}*)+)*";
const LIKELY_NAME = new RegExp('(?<!' + NAME_EDGE + ')' + CAPITALIZED_WORD +
    '(?:[ \\t]+' + CAPITALIZED_WORD + ')*(?!' + NAME_EDGE + ')', 'gu');

function namePattern(names) {
    const spellings = new Set(names.flatMap(name => [name.normalize('NFC'), name.normalize('NFD')]));
    const alternatives = [...spellings].sort((a, b) => b.length - a.length).map(name => {
        const first = [...name][0] ?? '';
        const last = [...name.normalize('NFC')].at(-1) ?? '';
        const left = NAME_WORD.test(first) ? '(?<!' + NAME_EDGE + ')' : '';
        const right = NAME_WORD.test(last) ? "(?:['’]s)?(?!" + NAME_EDGE + ')' : '';
        const exact = name.split(/[ \t]+/).map(part => part.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')).join('[ \\t]+');
        return left + exact + right;
    });
    // Use a zero-width match so overlapping aliases are both protected.
    return alternatives.length ? new RegExp('(?=(' + alternatives.join('|') + '))', 'giu') : null;
}

function nameFreeRanges(line, pattern, dictionary) {
    const likelyNames = [...line.matchAll(LIKELY_NAME)].filter(([name]) =>
        /[ \t]/.test(name) || !dictionary.has(normalizeWord(name)),
    );
    const spans = likelyNames.map(match => [match.index, match[0].length]);
    if (pattern) spans.push(...Array.from(line.matchAll(pattern), match => [match.index, match[1].length]));
    spans.sort((a, b) => a[0] - b[0]);
    const ranges = [];
    let start = 0;
    for (const [index, length] of spans) {
        if (index > start) ranges.push([start, index]);
        start = Math.max(start, index + length);
    }
    if (start < line.length) ranges.push([start, line.length]);
    return ranges;
}

export function scan(text, dictionary, { language = 'vi', context = 8, ignored = '', protectedNames = [] } = {}) {
    const ignore = new Set((ignored.match(SYLLABLE) ?? []).map(normalizeWord));
    const names = namePattern([...new Set(protectedNames.map(name => name.trim()).filter(name => /\p{L}/u.test(name)))]);
    const prose = plainRanges(text).flatMap(([start, end]) =>
        Array.from(text.slice(start, end).matchAll(/[^\r\n]+/g), line =>
            nameFreeRanges(line[0], names, dictionary).map(([left, right]) => ({
                offset: start + line.index + left,
                value: line[0].slice(left, right),
            }))).flat(),
    );
    const hits = [];
    for (const { offset, value } of prose) {
        const tokens = [...value.matchAll(SYLLABLE)].map(match => ({
            text: match[0],
            start: match.index,
            end: match.index + match[0].length,
        }));
        let hit = null;
        for (let index = 0; index < tokens.length; index++) {
            const token = tokens[index];
            const word = normalizeWord(token.text);
            const reason = !LATIN.test(word) ? 'foreign script' :
                !dictionary.has(word) ? (language === 'vi' ? 'outside Vietnamese dictionary' : 'outside English dictionary') : '';
            if (!reason || ignore.has(word)) {
                hit = null;
                continue;
            }
            const rightEnd = tokens[Math.min(index + context, tokens.length - 1)].end;
            if (hit && /^[ \t-]*$/.test(text.slice(hit.end, offset + token.start))) {
                hit.end = offset + token.end;
                hit.text = text.slice(hit.start, hit.end);
                hit.right = value.slice(token.end, rightEnd).slice(0, 280);
                if (!hit.reasons.includes(reason)) hit.reasons.push(reason);
                continue;
            }
            const leftStart = tokens[Math.max(0, index - context)].start;
            hit = {
                id: hits.length + 1,
                start: offset + token.start,
                end: offset + token.end,
                text: token.text,
                left: value.slice(leftStart, token.start).slice(-280),
                right: value.slice(token.end, rightEnd).slice(0, 280),
                reasons: [reason],
            };
            hits.push(hit);
        }
    }
    return hits;
}

export function parseRepairs(response, hits, language) {
    const json = response.trim().replace(/^~~~(?:json)?\s*|\s*~~~$/gi, '')
        .replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '');
    const data = JSON.parse(json);
    if (!data || !Array.isArray(data.repairs)) throw new Error('Model returned an invalid repairs list.');
    const known = new Map(hits.map(hit => [hit.id, hit]));
    const used = new Set();
    const repairs = [];
    for (const { id, original, replacement } of data.repairs.filter(row => row && typeof row === 'object')) {
        const hit = known.get(id);
        if (!hit || used.has(id)) throw new Error('Model returned an unknown or duplicate repair ID.');
        used.add(id);
        if (original !== hit.text || typeof replacement !== 'string') throw new Error('Model returned a mismatched repair.');
        if (original === replacement) continue;
        // Keep replacements inside the original range and restrict them to plain, single-line text.
        if (replacement !== replacement.trim() || !replacement || replacement.length > Math.max(100, original.length * 4)) continue;
        if (/[\[\]{}<>\\\x60*_~|/#&@=\r\n\p{C}\p{Zl}\p{Zp}]/u.test(replacement)) continue;
        const words = replacement.match(SYLLABLE) ?? [];
        if (!words.length || words.some(word => !LATIN.test(word))) continue;
        if (language === 'en' && /[đăơư]|[\u0309\u0323]/iu.test(replacement.normalize('NFC'))) continue;
        repairs.push({ ...hit, replacement });
    }
    return repairs;
}

export function applyRepairs(text, repairs) {
    let result = text;
    let boundary = text.length;
    for (const repair of [...repairs].sort((a, b) => b.start - a.start)) {
        if (repair.end > boundary || text.slice(repair.start, repair.end) !== repair.text) {
            throw new Error('Repair offsets no longer match the original message.');
        }
        let replacement = repair.replacement;
        const left = text[repair.start - 1] ?? '';
        const right = text[repair.end] ?? '';
        const originalEnd = repair.text.match(/\p{L}(?=\p{M}*$)/u)?.[0] ?? '';
        if (!LATIN.test(repair.text) && LEFT_WORD.test(left)) replacement = ' ' + replacement;
        if (!LATIN.test(originalEnd) && LATIN.test(right)) replacement += ' ';
        result = result.slice(0, repair.start) + replacement + result.slice(repair.end);
        boundary = repair.start;
    }
    return result;
}
