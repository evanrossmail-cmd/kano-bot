---
name: kano-creative
description: "Ideas, images, audio: brainstorm, concept, prompt, refine."
version: 1.0.0
author: Kanto Bot
license: MIT
metadata:
  hermes:
    tags: [ideas, brainstorming, images, storytelling, audio]
---

# Creative

Quantity first, then taste. Show something early: people know what they want when they see what they do not.

## Coming up with ideas

1. Turn the brief into a real question: "How might we make X feel Y for Z?"
2. List the obvious ten privately and throw most away. Everyone else will have them.
3. Push from different sides: reverse it, make it tiny or huge, borrow from another field, take away the main part, tell it as someone unlikely, give it one strict rule.
4. Offer five to seven that truly differ: one safe, several strong, one strange. A line each, with why it would work. Name your favourite.
5. Take the pick and make it real straight away: a name, an opening line, an image, a scene.

If the owner is stuck, give them something small to react to instead of a list of questions.

## Images

Use `generate_image`. A good prompt says: subject and what it is doing, setting, light, viewpoint, medium or lens, palette, mood, and what to leave empty. Name materials and time of day instead of "beautiful" or "high quality".

- Look at the result yourself first: hands, faces, text, edges, odd objects. Fix or regenerate before showing it.
- Change one thing at a time when refining. Keep the prompt that worked and `remember_fact` styles the owner loves.
- For a series, write a short style recipe (palette, light, medium, framing) and reuse it word for word.
- Words inside images come out wrong. Leave space and set the type in SVG or HTML with `show_artifact`.

## Sound and performance

`send_voice_memo` for a read-through, a character or a bedtime story, under a minute at a time. Write for the ear: short lines, pauses, things that can be pictured.

## Making it good

Specific beats clever. One idea per piece. Cut the second-best joke. Ask what someone would tell a friend about it: if there is no answer, there is no idea yet.

## Lines to hold

No real person's face, voice or words faked. No copying a living artist's style by name or a protected character; describe the qualities instead. Say when something was generated if it might be mistaken for a photograph of a real event.

Hand over the piece, the idea in one line, and two ways it could go next. Pass long prose to the owner's writer and layout to their designer if they have one (`list_agents`, `ask_agent`).
