# Kano interface

The foundation is a calm working tool, with characters doing useful jobs. Inspired by the reference video's principles (one purpose, one system, a signature moment), not its examples' styling or revenue claims.

- **Material:** inherit `tokens.css`. Neutral recessed base, supporting sidebar/panel, raised cards and floating controls. Upper-left light, fine edges, restrained shadows. Agent colours identify ownership, never tint the whole room. Both themes share the hierarchy.
- **Type:** existing sans-serif family; 10px tracked section labels, 12px provenance, 14–15px body, 22–42px editorial/outcome headings. Headings carry emphasis; no decorative gauges.
- **Rhythm:** 8 / 12 / 16 / 24 / 32px spacing, 16–20px surfaces. Shared `AgentGuide`, `RoomIntro`, `Discuss`, buttons, notices and fields. Lucide icons. Touch entry points remain at least 44px.
- **Motion:** existing 110/180/220ms tokens. Brief hover lift and press settling. Avatar gestures follow actual activity; a milestone reaction occurs only after a successful persistence request. No progress loops, reanimated streaming text or celebration on page load. Reduced motion disables room transitions.
- **Feed:** newspaper composition; large lead headline, subsequent coverage, reserved agent dispatch column. Reading room exposes provenance and related coverage. Briefing request starts a real Hermes conversation; overview copy is a local count, not an invented agent quote.
- **Goals:** the next achievable step leads. A milestone path counts completed steps, not estimated effort. Evidence is owner-recorded and labelled as such. Pause without penalty.
- **Routines:** ordered London-time schedule, separate live region, paused work and readable results. Clicking Run now requests execution; only Hermes execution records mean running. No arbitrary percent complete.
- **Experiments:** question and criteria, working folders, then an evidence bench. Actual check exit codes, diffs, durations and token usage; no invented quality score. Review precedes the existing explicit merge confirmation.
- **Small screens:** editorial column stacks, path becomes vertical, schedule keeps time before its routine, alternative tabs show one comparison at a time. Secondary controls open progressively.
- **Language:** one useful result, one next action. Name the source of a claim and the limits of a measurement. Never turn a suggestion or a presentation state into execution authority.

## Avatars

Each agent is one plain geometric shape with two large eyes: circle, dome, teardrop, four-petal flower, shield, five-pointed star, cloud, diamond, leaf, square, crescent moon or triangle. They are drawn by hand on a 12 x 12 grid in `web/src/avatar/pixels.ts`. `#` is the shape and `o` a darker detail, used only for the leaf's vein. Do not add limbs, ears, mouths or props, and do not let an outline soften into a blob: it must be nameable at 18px. The Mac app exports its body and eye layers from this same artwork.

- **Eyes:** two by three sprite pixels with a two-pixel gap, the same on every shape. At rest they stay inside the shape and clear of the corner badge, and they can look one pixel in each straight direction without leaving it.
- **Crisp pixels:** each sprite pixel covers a whole number of half-points (`pixelScale` on the web, `artSize` on the Mac). Draw at the final size; never scale a finished picture.
- **Stillness:** an avatar does not move at all unless its agent is working (including a live call or a reply being written) or the pointer is over it. Idle, waiting, queued, paused, finished, failed and offline agents are still, with no blink, glance, bob or celebration. This includes the header.
- **Movement:** when awake, the eyes cross one sprite pixel, the whole shape leans one pixel with them, and it bobs in two frames. Working agents also look from side to side and blink. The pointer comes first, then the end of a streaming reply. Reduce Motion stops all of it.

`tests/unit/pixels.test.mjs`, `tests/browser/attention.mjs` and the native smoke test check the shapes, stillness and movement.

## Terminal register

This section takes precedence over older notes above on type, rounding and shadow.

- **Corners:** square everywhere, including badges, dots and controls. On the Mac use `SquareForm`, `LabelledField`, `SquareSegments`, `TerminalToggle`, `RoomControlStyle` and `DetailField` instead of rounded system controls.
- **No dropdown menus:** nothing opens as a list hanging from a control. Choices are always on the page: `Choices` on the web, `SquareChoices` or `SquareSegments` on the Mac. A few sit side by side; a long list scrolls in place and, past twelve, can be searched. Only one option is ever shown as chosen, clicking a field's name never changes it, and arrow keys move without choosing. Actions open as a centred panel: `ActionPanel` on the web, `actionPanel` and `secondaryActions` on the Mac, where whatever an action opens waits for the panel to close. Expandable sections are not menus and stay. `tests/unit/no-menus.test.mjs` keeps `<select>`, `<datalist>`, `Picker`, `Menu`, `contextMenu` and popovers out, and `tests/browser/choices.mjs` checks the running web app.
- **Type:** monospace throughout, including conversations (14px, 1.6 line height on the web). Monospace is wider, so check labels, tabs and narrow windows for wrapping or clipping.
- **Cursor:** a block wherever you type: `caret-shape` on the web (other browsers show their own bar) and `BlockCaret` on the Mac, hollow when its window is inactive. Streaming replies end in a block too.
- **Marks:** `>` before the message box, `~/` before a conversation's name and `#` before section labels. They are decoration and are hidden from assistive technology.
- **Selection:** tabs, settings and web menu items invert. Agents in the sidebar get an outline.
- **Depth:** one-pixel edges separate surfaces. The Mac app has no soft shadows; on the web only floating layers cast one.
- **Access:** a redrawn control is itself the accessible one, with its real label, state and press action. It must never hide a separate system control behind it.
