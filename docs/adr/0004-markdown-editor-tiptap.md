# 0004: Unified Tiptap v3 Markdown Editor for Desktop

- **Date**: 2026-12-16
- **Status**: Superseded by [ADR-0006](./0006-first-party-markdown-codec-and-decoupled-mounting.md)（Tiptap v3 编辑器选型仍有效；`@tiptap/markdown` 底座与读写同实例挂载策略已被取代）

## Context

Following `ADR-0003`, `contentMd` stores `![alt](blob://<sha256>)` for CAS-archived images and `![alt](media://<id>)` placeholders resolved via `mediaManifest` for rich media (`live_photo`, `video`, `audio`, `embed`). Plain `<textarea>` editing exposes raw 64-character SHA-256 hashes and opaque `media://m1` tokens without visual preview, reordering, or local image pasting, while maintaining separate renderers for reading (`react-markdown`) and editing would duplicate complex syntax support (GFM tables, syntax-highlighted code blocks, and planned KaTeX, Mermaid, and Callouts).

## Decision

1. **Unified Read/Edit Engine via Tiptap v3**: Adopt `@tiptap/react` + official `@tiptap/markdown` as the single rendering and editing engine in `apps/desktop`. Reading mode runs with `editable = false` and never writes back to `contentMd`; clicking Edit unlocks the editor in place (`editable = true`) without layout jump.
2. **`contentMd` + `mediaManifest` as Single Source of Truth**: Keep existing `@clipopo/shared`, server PostgreSQL, SQLite, sync, and Obsidian mirror contracts unchanged. When editing a document, existing `mediaManifest` entries are preserved so undo (`Ctrl+Z`) never orphans `media://` cards.
3. **Custom `ClipopoMediaNode` (`NodeView`)**: Map Markdown image syntax (`markdownTokenName: 'image'`) to a custom inline atomic draggable node rendered via `ReactNodeViewRenderer` reusing `MarkdownMedia`. Canonical `blob://<sha256>` and `media://<id>` URLs are preserved during `parseMarkdown` / `renderMarkdown` round-trips, while rendering translates `blob://` to `clipopo-blob://blob/` and `media://` via `mediaManifest`.
4. **Local Image Ingestion IPC**: Add desktop-only `clipopo:blobs:ingest-image` (strict raster MIME whitelist excluding SVG, `<= 25MB`) so pasting, dropping, or slash-inserting local images writes bytes directly to local `CasBlobStore` and inserts `![alt](blob://<sha256>)`.
5. **Modern Authoring UX & Source Fallback**: Provide BubbleMenu, `/` slash command menu, code block language switcher + copy button, GFM tables, task lists, debounced auto-save + `Ctrl+S`, and a full-canvas monospace Markdown source view toggle.
6. **Phased Delivery**:
   - **Phase 1**: ADR-0004, unified Tiptap v3 core, `ClipopoMediaNode`, `clipopo:blobs:ingest-image`, BubbleMenu, `/` menu, table/task/code-highlight support, debounced auto-save, and source view fallback.
   - **Phase 2**: KaTeX math (`$...$` / `$$...$$`), Mermaid diagrams, Callouts (`> [!NOTE]`), highlight, and sub/sup extensions.

## Consequences

- Reading and editing share one visual representation with zero layout jump and native Live Photo/video/image preview during editing.
- Editing and saving a clipped document may normalize minor Markdown formatting differences (e.g., list markers or spacing) via `@tiptap/markdown`, while read-only browsing leaves clipped `contentMd` untouched.
- Revisit if `@tiptap/markdown` round-trip fidelity breaks on future custom extensions or if mobile needs a shared rich-text editor core.
