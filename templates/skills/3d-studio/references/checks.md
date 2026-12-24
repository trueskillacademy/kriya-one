# The build command

`node build.mjs <design folder> [options]`

| Option | Does |
|---|---|
| `--draft` | model checks and pictures only. The page and export files stay as they were |
| `--view iso,front` | only these pictures: iso, back, front, side, left, top, under |
| `--cut z=20` | cuts the cut picture at that place (x, y or z). Use it to see inside |
| `--set width=90,style=ribbed` | pictures at other slider values. Checks and page still use the start values |
| `--fit width=90` | only looks for clashes at these values, and changes no files |
| `--ends` | also looks for clashes with every slider at both ends. Small designs always do this |

Every build except `--fit` makes `pictures/` and `report.json` again, so after `--draft`, `--view` or `--set` finish with a
plain full build.

It ends with exit code 1 if there is an error. Everything it found is also in `report.json`.

## Messages

| Message | What to do |
|---|---|
| `"a" and "b" run into each other: ... around (x, y, z)` | Look at that spot with `--cut`. Move or resize a part. Only if it is meant, add it to `allow` with the reason |
| `gap a to b is ... wanted at least ...` | A fit you promised in `gaps` is too tight |
| `"x" is not a valid solid`, `is not closed` | Usually faces that only touch, or a fillet that is too big. See the end of `model.md` |
| `the CAD engine could not make this shape` | The same causes. Take out fillets one by one until it builds |
| `with width = 90: ...` | Fails only at that slider end. Tie the sizes together or narrow the slider |
| `"a" and "b" are only 0.05 mm apart` | Fine for a glued or pressed fit, too tight for a printed sliding fit |
| `not touching any other part: x` | It floats. Often a wrong `at` |
| `states safety as a fact` | Rewrite the sentence: what the figure is, and that it is an estimate |
| `parts missing from the shopping list`, `parts that no step puts in place` | Add them in `guide.js` |
| `scene "..." flies apart` | Collision shapes overlap at the start, a motor is far too strong, or a body has almost no weight |

`node try.mjs <design folder>` plays a Try it scene and prints its readings. Its options are at the top of the script. It also
names parts that are in no body or in two. The line at 0.0 s is read before the first step. A dragged thing arrives at the end
of the time given, so look at the lines after that. With `--simulate` it prints the figures of `simulate.js`.

The build does **not** know whether the design looks good, can be printed without support, can be put together by hand,
or is strong enough. Look at the pictures, and think the assembly through once in order.

## The canvas page

- Blank, or "The model did not load": run the full build again and show the folder again. A draft makes no page.
- "This browser cannot show 3D": WebGL is off in that browser. The export files still work.
- The first change of a size takes longest, because the shape engine loads then.
- Only what is in the design folder is served. Do not link to anything outside it.
- Keep `vendor/` and `vendor/licences/` as the build made them.
