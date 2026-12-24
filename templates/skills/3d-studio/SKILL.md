---
name: 3d-studio
description: "Designs physical things as parametric 3D models and shows each one on the canvas as an interactive page: turn, measure, cut open and explode the model, change its sizes with sliders, play with it under real physics, see estimated loads and weak spots, follow build steps with a shopping list and wiring, and download STL, STEP and 3MF files. Use when the user says \"design me a ...\", \"make a 3D model of ...\", \"I want to 3D print a ...\", asks for a bracket, stand, holder, enclosure, mechanism, gadget or small robot, wants an STL or STEP file of something new, or asks for a change to a design made with this skill (a \"Change request for ...\" message from the canvas). Not for weapons or weapon parts, and not for pictures, animations or game art."
metadata:
  kriya-source: bundled
  kriya-updated: "2026-12-23T00:00:00.000Z"
---
# 3D Studio

You write a short program that draws the thing. A build command checks it, renders pictures for you to look at, and
makes a page for the canvas. **One design = one folder = one canvas item.**

In the commands below, `${CLAUDE_SKILL_DIR}` is the folder this file is in. If your shell does not fill it in, write
that folder's path yourself. The scripts need only Node (tested with Node 24) and no install step or network.

## Scope

**This skill designs physical parts, not weapons.** No firearms, their components or accessories, ammunition,
explosive devices, weapon mounts, or replicas, props or scale models of weapons, whatever purpose is given; go by the
shape. Never use one as a sample. Decline in one sentence and offer to design something else.

## 1. Settle what it must do

Work out these from the request, and ask only for what you cannot sensibly assume. One message, at most three questions.

- What it holds, fits or does, and the sizes that follow from that. Look up real sizes of bought parts; do not guess them.
- How it is made: 3D printed unless the user says otherwise.
- Which tabs it needs. Every design has Model and Export. Add the others only when they earn their place:

| Tab | File | Add it when |
|---|---|---|
| Model | `model.js` | always |
| Try it | `try.js` | something moves, rolls, balances or reacts |
| Simulate | `simulate.js` | it carries a load, can tip, fall, wear or run hot |
| Build it | `guide.js` | there is more than one part to put together, or anything to buy |
| Export | made for you | always |

Say what you assumed when you show the design.

## 2. Make the folder

Put it in your own workspace, never inside this skill. The folder must be new or empty.

```
node "${CLAUDE_SKILL_DIR}/scripts/new.mjs" <design folder> --title "Phone stand"
```

This starts from `wall-hook`, a small two-part print with only `model.js`. **Use it unless the design has electronics.**
Write the other tab files yourself from the short samples in `references/tabs.md`. For electronics, motors and sensors
add `--from desk-robot`: it has all five tabs, but it is a lot of code to replace. Either way you replace the drawing, not
adjust it. Delete `try.js`, `simulate.js` or `guide.js` if the design does not need that tab.

Files you write: `model.js` and the optional three. Everything else in the folder is made by the build; do not edit it.

## 3. Write the model

Read `references/model.md` first: it lists the drawing functions, what a part can say about itself, and the mistakes
that cost time. The short version:

- Millimetres, Z up, the front faces -Y, standing on z = 0.
- `model.js` exports `about`, `params` (the sliders) and `build(p, cad)`, which returns `{ parts, gaps, allow }`.
- Make a slider only for what a person would really change. Three to six is plenty.
- Draw bought parts too (screws, bearings, boards), so the check can see that they fit.

Then check a draft, which takes seconds for a small design:

```
node "${CLAUDE_SKILL_DIR}/scripts/build.mjs" <design folder> --draft
```

**Look at the pictures it names** (`pictures/iso.png`, `back`, `front`, `side`, `top`, `exploded`, and a cut). Open them
with your image reader each time; a model can pass every check and still look wrong. Fix, and repeat until it is right.

## 4. Write the other tabs

Read `references/tabs.md` for the files you need, and look at `examples/desk-robot/` for a complete set.

- Every figure in Simulate says how it was worked out. What nobody has tested is marked `unproven`.
- Never write that something is safe, will hold or will not break. The build refuses such sentences.

- **Play every Try it scene without a screen before you believe it.** The build only checks that a scene runs, not that it
  behaves like the real thing. This prints the readings once a second:

```
node "${CLAUDE_SKILL_DIR}/scripts/try.mjs" <design folder> --scene <id> --do "1:nudge" --drag "1-3:ball>0,0,0.1"
```

  Add `--seconds 20` once for each scene, because some faults show late. `--simulate` prints the figures of Simulate.
  The two tabs must tell the same story: the same thing happens, at about the same size. A small difference is fine if
  you can say where it comes from (friction, for example). Otherwise one of them is wrong.

## 5. Build it

```
node "${CLAUDE_SKILL_DIR}/scripts/build.mjs" <design folder>
```

The full build also moves every slider to both ends, tries every scene, case and step, writes the export files and
opens them again. A small design takes a few seconds, a large one about half a minute and up to 1 GB of memory, so run
one build at a time.

- `ERROR`: must be fixed. The page is not updated while there is one.
- `look`: read each one. Two parts a fraction of a millimetre apart is right for a sliding fit and wrong for a wall.
- `meant`: overlaps you allowed yourself. Check that the reasons are still true.
- `page ready`: the folder can be shown.

If it says that clashes at the slider ends were not looked for, run it once more with `--ends` before the last version.
What each message means and how to fix it: `references/checks.md`.

## 6. Show it on the canvas

1. `canvas_show({ title, folder })` with the design folder. **Keep the item_id it returns.**
2. `canvas_check({ item_id })`, and look at its screenshot. Fix script errors, failed requests or a blank page before
   you tell the user it is ready.
3. Tell the user in a few lines: what it is, its size and weight, what you assumed, and what to measure before printing.

If you are a worker without `canvas_show`, report the full path of the design folder and let the master show it.

**Tab links.** The page address can end in `#try`, `#simulate`, `#build` or `#export` to open on that tab. Anything
else, or a tab the design does not have, opens Model.

## 7. Change it

Every change is a new version of the same canvas item. Never make a second item for the same design.

1. Edit the files in the same design folder.
2. Build. Look at the pictures.
3. `canvas_show({ title, folder, item_id })` with the item_id from before, then `canvas_check`.
4. Say what changed, and anything that changed with it (size, weight, other parts).

If you no longer know the item_id, find the design in the canvas item list instead of showing it as new.

**Messages from the Ask button.** In the Model tab the user can tap a spot and write what should change. It arrives in
the chat as `Change request for "<title>", part "<name>" (<id>) at x, y, z mm: <their words>`, with a picture and data:

| Data | Use it for |
|---|---|
| `design` | which folder: the title in lower case with hyphens |
| `part` | the `id` in `model.js` |
| `point_mm`, `facing` | the spot in the whole design, and which way that face looks |
| `point_on_part_mm` | the same spot in the part's own drawing, before `at` and `turn` |
| `near` | the hole, edge or corner closest to the tap |
| `params` | the slider values the user was looking at |
| `exploded` | true if the parts were pulled apart. Then `point_mm` and `near` are shifted with the part: use `point_on_part_mm` |

Find the line that draws that spot and change that. If other parts use the same shape (a pair of trays, four feet),
change them all when the design depends on them being equal, otherwise only the one tapped, and say which. If `params` differ from the values in `model.js`, the user has
moved sliders: make those the new `value`s, so their work is not lost, and say so. If the words fit two readings, pick
the likelier one, do it, and name the other.

## What to tell the user, always

- **Results are estimates.** Weight comes from volume and material. Simulate uses hand formulas, and Try it is a model
  to play with. Neither is a test.
- **Measure bought parts first.** Sellers use one name for slightly different sizes.
- **Nothing made with this skill has been printed yet**, as far as the skill knows. Suggest printing the smallest part
  that has a fit first, to find the right gap for their printer.
- When people could be hurt if it fails (carrying a person, overhead, mains voltage, hot, fast), say plainly that
  someone qualified must check it, and do not present a figure as permission.

## Good to know

- The folder is self-contained, about 8 MB for a small design and 30 to 40 MB for a large one, mostly export files.
- The first view sends under 1 MB. Moving a size slider loads the shape engine (about 5 MB) once; Try it loads physics.
- A design with one part is fine. So is a design without any slider.
- The shapes are made with Open CASCADE Technology (LGPL 2.1), kept as separate, replaceable files. All libraries and
  their licences: `licences/THIRD-PARTY.md`. The build copies the licences into every design; leave them there.
