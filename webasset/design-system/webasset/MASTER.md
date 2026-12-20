# WebAsset — UI Design System

> Source of truth for WebAsset interface work. Read this before changing page structure, styling, or interactions.

## Product and design direction

- **Product:** local, desktop-first library for game development and film commentary. This is a working tool, not a landing page or marketing dashboard.
- **Direction:** compact campus notebook (校园手账) with game-style controls.
- **Design dials:** variance 2/10, motion 1/10, density 4/10. Keep layout predictable, motion nearly invisible, and information compact without making controls cramped.
- **Primary content:** character artwork, interactive 3D models, scenes and audio waveforms. UI chrome should support these assets rather than compete with them.
- **Architecture:** preserve the current vanilla HTML/CSS/JavaScript + Three.js stack.

## Layout hierarchy

1. Keep 角色、场景、音效、音乐 in the top bar. The project selector stays at the top right and filters characters and scenes together.
2. Keep search and asset selection in the left rail. Use the remaining space for the active preview.
3. Character stages follow 设定、高模、精修、动画. Keep counts in the header and playback controls near the model.
   - Use 资料、四列正面全身稿、正面全身、三视图 for character design. Only undecided original designs need four candidates. Use a horizontal T pose with front and right-facing side above a full-width overhead view. Keep identity and the full front view inside 资料. Crop its upper half for the sidebar. Keep reference files in storage without a separate gallery.
   - Open one high-poly model directly. Resolve each production model once, preferring the primary GLB and falling back to the catalog. Keep previews, textures, intermediate models and archive files out of the picker. Expose model and UV views in 精修, and one action picker in 动画. Offer 3D and 序列帧 as preview modes only when both exist. Keep the action, frame and playback state across switches.
   - For new or rebaked character actions in every project, use the approved 铜哨二连斩 cadence of 8 poses per second. Share the same held poses and frame durations between STEP 3D and sprite previews. Honor the recorded timebase, exact final hold and original duration. Keep existing assets at their authored timing.
4. Keep music prompts collapsible and audio transport below the waveform.
5. Stack the rail above the preview on phones. Allow local scrolling within compact toolbars.

Do not introduce a hero section, FAQ layout, generic analytics dashboard, or bento-card grid by default. Those patterns do not match this product.

## Content rules

- Use short Chinese labels and action verbs: e.g. `新增角色`, `上传 GLB`, `播放 Run`.
- One concise heading per functional area. Do not repeat the same information in headings, badges, helper text, and buttons.
- No marketing slogans, decorative English eyebrow labels, long introductions, or permanent paragraphs explaining obvious controls.
- Prefer icons, thumbnails, filenames, and direct visual state over explanatory prose where the meaning is clear.
- Put optional explanations in a tooltip or contextual help. Keep empty/error messages to one short sentence and offer the next action when useful.
- Keep labels visible for data entry and ambiguous fields. The top-right project filter shows only the native select and its current value. Use aria-label="选择项目" without a visible prefix, folder icon or helper copy.

## Visual language

Use the tokens in public/css/notebook.css across all four workspaces.

| Role | Token | Value |
|---|---|---|
| Graph paper | --bg | #d8eee7 |
| Paper | --panel | #fffbef |
| Preview panel | --panel-raised | #fffefa |
| Outlines and text | --ink | #202c46 |
| Secondary text | --muted | #526078 |
| Links | --accent | #096d61 |
| Current tab and primary action | --yellow | #ffd451 |
| Selection | --mint | #90e6cc |

- Use 2px ink outlines and short hard shadows on panels and key actions. Keep list rows flat until selected.
- Keep the grid behind content. Preserve image colors and the 3D viewport lighting.
- Keep the existing system Chinese font stack unless there is a clear, tested reason to change it. Do not load remote fonts for cosmetic reasons.
- Set text and background together for every control and state, including native select menus, placeholders and toasts. Check normal text against its rendered background at 4.5:1 or higher. Use ink on paper or white for forms.
- Use a compact spacing rhythm based on 4, 8, 12, 16, and 24px. Do not add large editorial whitespace to a dense working surface.

## Interaction and accessibility

- Every control must have a clear purpose, state, and feedback. Avoid hidden actions and hover-only functionality.
- Icon-only buttons require an accessible name and a visible tooltip/title.
- Preserve keyboard operation, visible `:focus-visible` states, semantic form labels, and appropriate ARIA/live-region feedback.
- Use concise loading, success, failure, and empty states. Do not silently fail or show placeholder content as if it were real data.
- Use restrained transitions for state feedback only. Do not add scroll-triggered reveals or ambient motion. Respect `prefers-reduced-motion`.
- Ensure touch targets are comfortably usable on narrow/touch layouts and keep adequate spacing between adjacent actions.

## 3D workspace

- Give the model viewport the largest practical area within its panel.
- Keep high/low/UV switching and Run controls adjacent to the viewport and visually secondary to the model.
- Do not surround the viewport with multiple nested cards or explanatory text.
- Keep model loading, missing-model, missing-UV, and animation states explicit but concise.
- Do not trade model readability or rendering performance for decorative UI effects.

## Non-goals

- No marketing-page layout or oversized hero copy.
- No decorative cards, badges, gradients, animations, or shadows without a functional reason.
- No framework migration or dependency additions for visual polish alone.
- No broad visual redesign or theme change unless the user requests it.

## Before delivery

- Check the page at the normal desktop size and a narrow viewport.
- Confirm that the primary images and 3D model remain the visual focus.
- Confirm there is no repeated or unnecessary explanatory copy.
- Test the main controls, keyboard focus, empty/error states, and responsive layout.
- For a formal UI review, run the installed `web-design-guidelines` skill against the changed files using its latest guideline source.

