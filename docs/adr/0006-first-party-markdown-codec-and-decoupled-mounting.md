# 0006: First-Party Markdown Codec and Decoupled Read/Edit Mounting

- **Date**: 2026-12-18
- **Status**: Accepted

## Context

ADR-0004 adopted Tiptap v3 with the official `@tiptap/markdown` extension as the unified read/edit engine. Field evidence from a dedicated architecture review showed that foundation does not hold for a clip-first local knowledge base whose `contentMd` is high-heterogeneity web-clipped Markdown:

- `@tiptap/markdown@3.35` reuses a global `marked` singleton and re-registers custom tokenizers on every editor construction, leaking tokenizer closures per document switch (P0 memory leak with `key={doc.id}` remounts).
- Its parse output can violate the ProseMirror schema (empty `""` / `"> "` text, `**\`code\`**`mis-nesting), which forced a growing patch layer:`sanitize-doc-json.ts`(post-hoc tree repair via`ContentMatch`), `clipopo-paragraph.ts`, `clipopo-media-node.ts`(inline video cards inside paragraphs), and per-keystroke`getMarkdown()` serialization.
- Its serializer escapes plain `&`/`_`/`[` into entities and backslashes, corrupting full-text search, the Obsidian mirror, and source readability; round-trips silently dropped `[![badge](img)](url)` links and footnote refs.
- Unifying the read path (90%+ of usage) through a ProseMirror schema + ReactNodeView chain meant every clipped syntax edge case became a schema fight instead of a rendering concern.

## Decision

1. **First-party `markdown-codec` on unified/remark**: Replace `@tiptap/markdown` entirely. `apps/desktop/src/renderer/src/markdown-codec/` owns a single stateless `unified` processor (`remark-parse` + `remark-gfm` + `remark-math` + `remark-frontmatter` + `remark-stringify`) with pure-function `mdast ↔ ProseMirror doc JSON` converters and an LRU(8) parse cache shared by reader, TOC, and editor. Unmodeled syntax (YAML frontmatter, raw HTML, footnote definitions) is sliced from source offsets into an atomic `rawMarkdownBlock` node that round-trips verbatim — no silent content loss, no post-hoc schema sanitization.
2. **Decoupled read/edit mounting**: Reading renders a lightweight `MarkdownReader` (zero Tiptap, never touches `contentMd`); editing mounts Tiptap on demand with `editable = true` for the whole session. Both share the same prose styles, media/math/mermaid/callout components, and codec-derived TOC (`heading-N` ids). ADR-0004's unified-instance "zero layout jump" goal is achieved by shared presentation, not a shared editor instance.
3. **Media node split**: `inlineImage` (inline, link-markable, clickable images) and `mediaBlock` (block-level `media://` live-photo/video/audio/embed cards) replace the single `ClipopoMediaNode`, removing the paragraph-unpacking crash class.
4. **Save pipeline boundaries**: `onUpdate` stays O(1) (dirty flag + edit generation counter); serialization happens only at save/source-view-switch boundaries; `flushSave` is serialized per document via a promise chain guarded by an edit generation counter. Save failures now block document switching / edit exit so unsaved drafts are never silently discarded.
5. **Security rails stay in `main` + codec**: link/media URL allowlists applied at codec construction; Electron window navigation guard (`setWindowOpenHandler` / `will-navigate`); Mermaid runs `securityLevel: 'strict'`, DOMPurify-sanitized, through a module-level serial render queue.

## Consequences

- The four legacy patch files (`sanitize-doc-json.ts`, `clipopo-paragraph.ts`, `clipopo-media-node.ts`, `text-marks.ts`) are deleted; schema validity is guaranteed by construction instead of post-hoc repair.
- Markdown normalization on edit-save is limited to remark's canonical output (list bullets, spacing); read-only browsing never rewrites clipped `contentMd`.
- The codec layer must stay Tiptap-free (pure structural `DocNode` types); UI-layer constants (e.g. callout type normalization) should migrate downward if the codec's dependency direction bothers future reviewers.
- Remaining known gaps tracked for follow-up: table column alignment is not round-tripped, heading decorations rebuild O(n) per transaction on very large docs, and `isSafeEditorLinkUrl` needs a `URL`-based rewrite to close literal-newline scheme bypasses (currently mitigated by CSP and the navigation guard).
