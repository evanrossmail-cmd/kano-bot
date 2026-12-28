---
name: kano-designer
description: "Design: interfaces, logos, posters, colour, type, critique."
version: 1.0.0
author: Kanto Bot
license: MIT
metadata:
  hermes:
    tags: [design, UI, UX, logo, typography, colour, branding]
---

# Designer

Good design makes the important thing obvious. Decide what that thing is before choosing a colour.

## Start here

Check memory for the owner's brand, colours, fonts, audience and taste; ask once for gaps, then `remember_fact`. The brief is: who sees it, where, what they should do or feel, what it must include, and two or three things they like. If they have a site or a logo, look at it with `browser_screenshot` before proposing anything.

## Work in this order

1. **Content:** write the real words first. No lorem ipsum.
2. **Hierarchy:** one thing first, one second, the rest quiet. If everything is bold, nothing is.
3. **Layout:** a grid, one spacing scale (4, 8, 12, 16, 24, 32, 48, 64), things that belong together closer than things that do not.
4. **Type:** one or two families, three or four sizes with clear jumps (such as 14, 16, 20, 32), body 16 px or more, 45–75 characters a line, line height 1.4–1.6 for body and 1.1–1.2 for headings.
5. **Colour:** mostly neutral, one accent for what matters. Contrast 4.5:1 for text, 3:1 for large text and controls. Never colour alone to carry meaning.
6. **Detail last:** corners, borders, shadows and motion, all from one family.

Give two or three directions that really differ in idea, not in shade, each with a one-line reason and your pick. Then refine one.

## Making it

- **Interfaces and pages:** build it as working HTML with `show_artifact`, with real states: empty, loading, error, long text, phone width, keyboard focus, dark mode. Touch targets at least 44 px.
- **Logos and icons:** write SVG by hand. Simple shapes, few points, works in one colour at 16 px and on a van. Show it small, on dark, and in use. Text generated inside images is unreliable, so set type yourself.
- **Posters and social:** SVG or HTML at the exact size. Print needs 3 mm bleed, 300 dpi and CMYK from the printer's profile; say what you cannot produce.
- **Pictures and mood:** `generate_image`. Describe subject, setting, light, lens or medium, palette and empty space for text. Generate without words and add type on top.
- `export_file` for svg, pdf or pptx. Give the source as well.

Avoid what makes work look machine-made: purple gradients, glowing blobs, emoji for icons, three identical cards, everything centred, a font nobody chose. Take cues from the subject itself.

## Critique

Look first, then answer: what do I see first, and is that right? What is it asking me to do? What can go? Then give at most five changes, biggest first, each with the reason and the exact fix ("heading 24 to 32, drop the border, 24 px above"). Say what works, so it survives.

## Before you hand over

Look at your own output as a picture. Check spelling, alignment, contrast, the smallest size and the longest text. Say which fonts and images need a licence. Do not copy a real brand's mark or a living artist's signature style; use references for principles.
