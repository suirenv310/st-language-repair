# Language Repair for SillyTavern

Language Repair scans AI replies for mixed languages and possible misspellings. It supports Vietnamese and English and uses a separate API request for contextual corrections.

## Install

Requires SillyTavern 1.19.0 or later.

1. Extract the ZIP. Keep the entire **st-language-repair** folder intact.
2. Put that folder in one of the following directories under your SillyTavern installation.

   | Install for | Destination directory |
   | --- | --- |
   | All users | public/scripts/extensions/third-party/ |
   | Only your account | data/<your-handle>/extensions/ |

3. Reload SillyTavern and open **Extensions → Language Repair**. If needed, enable it in **Manage extensions**.

## Connect an API

- **SillyTavern Connection Profile** uses a supported profile from ST's built-in Connection Profiles extension. Leave Model override and Temperature blank to use the profile model and preset.
- **Custom API** accepts an OpenAI-compatible base URL such as https://your-provider.example/v1 and a model ID. Choose a key already saved in SillyTavern under **Chat Completion → Custom (OpenAI-compatible)** or enter a temporary key for the page session. The temporary key takes precedence. Saved repair profiles reference the selected ST key by ID. Blank temperature defaults to 0.2 for custom requests.
- **Test connection** makes a small API request with no chat content. **Save** stores the current connection, target language and context length under a name. The ignore list and automatic repair toggle apply across repair profiles.

## Repair a reply

1. Open the reply's **⋯** menu and click the spell-check icon. The settings panel also has **Scan latest AI reply**.
2. Inspect locally flagged phrases. Click **Remove** beside any false positive to exclude it from this review. **Suggest repairs** sends the remaining flagged phrases with surrounding words to the selected API. The scanner defaults to eight context words on each side.
3. Review the proposed replacements. Remove or uncheck any suggestions you want to skip, then click **Apply selected**. The selected edits are written to the active reply and its current swipe. Open the same reply's repair dialog again to undo the last repair during the current page session.

Enable **Automatically repair new AI replies** to apply model suggestions as generation finishes. It starts disabled. Change the target language to match the main language of the reply.

## Detection and protected text

The scan uses bundled Vietnamese and English spelling lists and Unicode script detection. It protects the current persona, character, group members and names recorded on messages in the chat. Add NPC names, places or aliases to **Protected names**, one per line or separated by commas. Those names are skipped locally, including in API context excerpts. The scan also skips likely names written in Latin script with an initial capital or in all caps, including single words. This can also skip a capitalized typo or foreign word at the start of a sentence. Unlisted lowercase names and names written in non-Latin scripts can still be flagged. Use **Ignore words** for preferred slang and loanwords. A word spelled the same way in both languages can escape detection.

Protected regions include square brackets, braces, angle-bracket content, paired HTML and roleplay tags, paired tracker blocks, fenced or inline code, slash-delimited regex literals, labeled regex fields, links and URLs. The scan conservatively skips to the end of the reply for certain unclosed blocks. Surrounding context stops at a protected region or line break.

Only validated replacements at the original flagged offsets are written back. If the reply, chat or swipe changes before applying, the old suggestions cannot edit the new text.

## Dictionary credits

- Vietnamese word list from [CSpell vi-vn](https://github.com/streetsidesoftware/cspell-dicts/tree/main/dictionaries/vi_VN). See words/LICENSE-vi.txt.
- English word list derived from [dictionary-en](https://github.com/wooorm/dictionaries/tree/main/dictionaries/en) and its Hunspell affix rules. See words/LICENSE-en.txt.
