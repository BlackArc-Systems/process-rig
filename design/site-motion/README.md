# ProcessRig workshop motion design

Design direction by Astra. The concept, shot plan, and technical plan are for the ProcessRig product site.

![Three concept frames showing agents working across a workshop, reviewing a physical document together, and leaning into a failed check at the test bench](workshop-concept.png)

The first viewport opens on an occupied workshop. Plumb is pulling a marked-up sheet from a printer, Rivet is already working at a keyboard, and Folio crosses the foreground on an errand. Keep **Agents do the work. You call the shots.** in the quiet wall space. Let desks and people run right up to the screen edge. Use a wide frame to establish the room, a tracking shot to follow the work, and a close-up when hands and documents matter.

## Look and cast

Keep BlackArc’s navy, azure, bone, and Space Grotesk, Inter, and JetBrains Mono. Use warm window light, graphite flooring, pale steel, and people in matte navy workwear. Azure marks active tools and the folded corner of the work packet. Orange marks failed checks. Foreground desks, cables, and people occasionally obscure the view. The room should look occupied rather than arranged for a presentation.

| Character | Readable silhouette | Work the viewer can see |
| --- | --- | --- |
| Plumb | Curls, round glasses, rolled planning sheet | Pulls paper out of the printer, sorts requirements, turns to listen, revises a line, carries the packet across the room. |
| Rivet | Headphones, rolled sleeves, forward lean | Moves a chair, types against a visible keyboard, reads check output, points out a missed row, and fixes it. |
| Reviewer | Taller silhouette, narrow clipboard, steady stance | Compares two outputs, traces a discrepancy with a finger, then hands back a marked test strip. |
| Folio | Hair tied back, binder clip, quick long stride | Moves between desks, gathers evidence, clips it to the packet, and files the finished handoff. |
| Operator | Seen across a desk or over the shoulder | Reads the draft, strikes through a line, returns it, reviews the change, and signs the sample approval. |

Every shot follows the same white activity-export packet with its folded azure corner and three punched holes. Its location, current revision, and handler connect the scenes. The concept image illustrates composition, poses, and material. Build the production scene from editable layers and rigs.

## The scroll sequence

Aim for five to six viewport heights of desktop scroll across one full-bleed sticky scene. The camera moves across the floor and cuts closer for detailed work. A caption in the wall or desk space explains the product moment. Keep room features visible between shots so visitors can tell where they have moved.

| Scroll position | Shot and camera | Action that stays alive when you stop | What the viewer learns |
| --- | --- | --- | --- |
| 0–13% | Wide. Low foreground desk and tall figures. Pull toward the printer. | The printer advances a page, Plumb reaches to catch it, and Rivet alternates typing with reading. Folio brushes past the frame. | A request and attached workbook start a thread. |
| 13–26% | Track to Plumb’s drafting table with window and desk parallax. | Plumb compares the source workbook with the draft, makes a pencil mark, and checks the source again. | The planner turns the request into versioned requirements and tasks. |
| 26–39% | Move past Rivet’s shoulder so the monitor and talking coworker share the frame. | Rivet turns to listen while Plumb gestures at the date filter. The monitor reveals a sample question, reply, and follow-up. | Worker Chat holds a direct conversation with a specific worker. |
| 39–57% | Match cut to the folded corner on the operator’s desk. Get close enough to see fingers, pen, and paper. | A hand traces a requirement, marks it for revision, and turns to v2. At the decision beat, Plumb waits and the operator reads before signing. | Request changes, inspect the revision, then approve it before implementation. The signature is labeled as an example. |
| 57–71% | Follow the approved packet in Rivet’s grip to the build bench. Pan alongside the desk. | Rivet sits, sets the packet down, types, and checks a visibly changing export preview. A second station runs checks in parallel. | A blueprint hands work to the builder and can run independent stages together. |
| 71–87% | Pan to the reviewer and then briefly back toward Rivet. | The reviewer points at the missing midnight row and slides the test strip back. Rivet fixes the issue, reruns the check, and turns the monitor for a second look. | Independent review catches an edge case. Rework and a fresh verification happen before handoff. |
| 87–100% | Folio’s hands fill the frame as they clip the evidence. Then pull wide and release the pinned scene. | Folio sorts the spec, revision, and check strip into one handoff; the next work order is already arriving. | The draft PR carries the work and evidence. The same floor can handle business work such as quoting. |

At narrow widths, frame one pair and the object they handle. Use a separately authored camera path so the artwork stays large enough to read. The first screen gives the upper quarter to the headline and the center to the workers. Keep captions and any secondary actions below their hands. Preserve normal vertical scrolling.

## Playback and decisions

- **Scroll directs the camera and story position.** It determines which desk is in frame, who has the packet, which revision is visible, and when the example has reached a new stage. Fast scroll, reverse scroll, and chapter links resolve directly to the same state at the same position.
- **Time keeps the room alive.** Typing, reading, talking, glancing, checking, and paper feeds loop whenever the scene is visible. Start with 3–7 second loops with offsets per worker and a short overlap when poses change. Use loops with physical intent. For example, Rivet stops typing to read a line, corrects one value, then resumes.
- **The packet only changes owners at contact.** On a handoff, both hands share a recorded contact pose before ownership switches. Fingers cover the edge on the receiving hand. Walking uses distance-matched footfalls; typing and writing target keyboard and paper anchors.
- **The narrated example flows on its own.** There are no Next or Play steps. A labeled sample revision and approval become visible naturally at the relevant scroll positions. Scrolling cannot act on a real request, persist a sample decision, or send a message.
- **Optional interactions branch out of the story.** Provide a small *Try this review* control at the decision shot and *Try Worker Chat* near the monitor. Each opens a standard HTML interaction with sample data. Editing, sending, and approving require an explicit action there. Closing returns to the same scroll position and retains the local sample draft.
- **Pause is an accessibility control.** A visible *Pause motion* control freezes the room without trapping scroll. Respect reduced-motion from first paint by showing unpinned stills with the same captions and optional interactions. Stop work when the scene is offscreen or the tab is hidden. [W3C guidance on animation from interactions](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html)

## Page after the workshop

Let the scene open onto a second work order from sales. Show a labeled email and an RFQ, look up the cost, and reveal the customer quote and internal costing as two separate artifacts. Then use an editorial run trace with annotated evidence and shared visual objects instead of rows of matching feature cards.

- **Configure the team.** Show the blueprint for the story, add a parallel stage in the diagram, and let visitors inspect the corresponding source. Include skills, model routing, tool scope, typed behaviors, pinned revisions, and scheduled or event-driven intake.
- **Operate the factory.** Connect one real workspace view to each main action. Show the approval history, failed attempt, checkpoint retry, metrics, evaluation, and output. Keep the current BlackArc screenshots available as a workspace tour.
- **Run it yourself.** Show the control plane, model and tool connections, verification runner, and data location. Close with the existing quick start and docs. Keep the three current sample runs as an optional sandbox below the main story.

## Animation engine

Use **Rive for authored character rigs and reusable movement**, with one JavaScript scene director for native scroll, camera transforms, prop ownership, chapter state, and optional HTML interactions. Author characters as layered vector art, with separate torso and head turns, eyes and gaze, upper and lower limbs, open and gripping hands, a pen grip, profile walk poses, and desk contact points. Rive’s bones and constraints support the rig. Its layered state machines can blend body actions with looks, blinks, and expression. Its low-level web runtime can draw multiple artboards to a shared canvas. [Rive character animation](https://rive.app/use-cases/character-animation) · [Rive state machines](https://rive.app/docs/editor/state-machine/state-machine) · [Rive web runtime](https://rive.app/docs/runtimes/web/web-js)

Keep baked workshop layers behind the cast and near props in front of them. Use a fixed visual order per shot when the camera crosses a desk. The Vite site should lazy-load the scene module and runtime from local assets. Keep the copy, buttons, captions, transcript, and file explorer in HTML. No app backend or third-party call is needed for the narrated sample.

Prove the handoff first with the intended Rive art and timing. If editable rig authoring is unavailable, prototype the same shot in Canvas2D using articulated parts and the same contact marks. Before committing the larger production, judge the proof by the quality of the movement, the ability to edit it, and how it performs on a phone.

## Build sequence

| Pass | Deliverable | Acceptance check |
| --- | --- | --- |
| 1. Art and blocking | Workshop layout, three final reference frames, character turnarounds, a desk and packet model sheet, and vertical crops. | You can tell who is doing what in silhouette. On mobile, faces, hands, and the packet are legible without zoom. |
| 2. Ten-second motion proof | A live loop with overlapping work, Plumb carrying the packet, hands making contact, and the operator writing. Include a scroll push to the desk. | The room stays alive when scroll stops. Feet plant, wrists meet the prop, and the pen hits the page. A still captures only a fraction of what communicates the scene. |
| 3. Scroll story | Build all seven shots, the reversible sequence, captions, pause control, and optional review and chat. Put it in the first viewport of `apps/site`. | No Next clicks to see the story. Scrolling up or jumping chapters keeps the copy, packet, and revision consistent. Optional decisions require a click. |
| 4. Feature depth | Add the quoting handoff, annotated run trace and Studio explanation. Reuse the existing factory file explorer, workspace tour, sandbox, and install commands. | A visitor can connect each capability to a concrete action or artifact. The story and supporting page remain reachable with motion paused. |
| 5. Verify and ship | Test the production build, visual review at 1440, 768, 390, and 320 px, mobile device performance, keyboard and screen reader navigation, reduced-motion, and asset failures. | Target 60 fps on desktop and 30 fps on a representative midrange phone. Cap device-pixel ratio, cache scenery, and avoid frame loops outside the scene. Check fast scrolling, reverse, resize, reload into a chapter, pause, and return from the optional sample controls. |

The existing page already contains the facts and sample interactions. Use that material in the transcript and optional exercises. Replace the boxed character demos in the main story with the shared floor when the motion proof passes.
