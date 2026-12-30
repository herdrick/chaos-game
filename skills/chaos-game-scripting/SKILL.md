---
name: chaos-game-scripting
description: Writes and fixes scripts for the Interactive Chaos Game web page (chaos-game-3d.html), which plots fractals and attractors point by point in 2D or 3D. Use when someone wants a fractal, attractor, chaos game rule, slider or point coloring for that page, shares one of its links (chaos-game-3d.html?code=...), or pastes an error from it. Use it together with the mathjs skill, which covers the language the scripts are written in.
license: Apache-2.0
---

# Scripting the Interactive Chaos Game

The page: https://herdrick.github.io/chaos-game/chaos-game-3d.html

The user's code goes in two boxes, under 'Customize the "next point" code':

1. **Initialization code** runs once, before the first point. It runs again from scratch whenever a slider moves.
2. **Code to calculate the next point** runs once for every point, often 100,000 times. It reads `currentPoint` and sets `nextPoint`.

The code is MathJS expression syntax, version 15. **It is not JavaScript.** Read the `mathjs` skill before writing any: it's in `../mathjs/SKILL.md`, or at https://raw.githubusercontent.com/herdrick/chaos-game/main/skills/mathjs/SKILL.md

This skill covers only what the page adds to MathJS.

## If you can work the page yourself

If you have the page's tools, like `change_code` and `move_sliders`, use them to do what the user asks. The next section doesn't apply then.

## If you can't: what to give the user

- Give the complete contents of both boxes, as two code blocks labeled with the names above. Don't give fragments to merge.
- Tell them to paste each into its box and press "New point cloud".
- If you can run code, also give a link that opens the page with the code in it (see "Making a link"). Never write out such a link by hand: you will get the encoding wrong.
- Add sliders for the numbers that are interesting to play with.

## Variables and functions of the page

You set these in the initialization code. All are optional.

| Name | Meaning |
| - | - |
| `currentPoint` | The starting point, like `[100, 100, 100]`. Default: random. |
| `targetsCount` | How many default targets to make, spread evenly on a sphere of radius 500. Default: 4. |
| `targetPoints` | Your own targets, instead of the default ones: a matrix with one target per row. `[]` means no targets. |
| `pointsCount` | How many points to plot. Default: 100000. |
| `opacity` | From 0 to 1, for points whose color has no opacity of its own. Default: 1. |

You use these in the next point code:

| Name | Meaning |
| - | - |
| `currentPoint` | The latest point. Read it. |
| `nextPoint` | Set it to a list of numbers, like `[100, 200, 300]`, or to a complex number, which is plotted as the 2D point `[re, im]`. It becomes `currentPoint`. To calculate with `currentPoint` as a complex number, also start it as one in the initialization code. |
| `targetPoints`, `targetPointsLength` | The targets, and how many there are. They have no value yet in the initialization code, unless you set `targetPoints` there yourself. |
| `nextPointColor` | Optional. `[red, green, blue]` from 0 to 255, or `[red, green, blue, opacity]` with opacity from 0 to 1. Or any CSS color as text, like `"red"`, `"#ff8800"` or `"rgb(255 0 0 / 30%)"`. It stays in effect until you set another. Default: white. |

- `nextPoint` and `nextPointColor` are cleared after each point. To use the previous values, read `currentPoint` and `currentPointColor`.
- For a few fixed colors, list them in the initialization code: `colors = ["red", "gold", "#3388ff"]`, then `nextPointColor = colors[target]`. For colors that are calculated for each point, use number lists.
- For a 2D plot, points can also be complex numbers, like `nextPoint = currentPoint^2 + c`. Start with a complex `currentPoint`, like `complex(100, 100)`. `targetPoints` can't be complex.
- The next point code can change `targetPoints`, and the change stays. To do something every 1000 points, count them: `n = 0` in the initialization code, then `n = n + 1` and `targetPoints = mod(n, 1000) == 0 ? targetPoints + [0, 0, 1] : targetPoints`.
- Any other variable keeps its value from one point to the next. Give it its first value in the initialization code.
- The view shows about -600 to 600 on each axis, centered on `[0, 0, 0]`, on a dark background. Scale and center the result to fill roughly -500 to 500.
- For a 2D plot, use 2 coordinates everywhere: in `currentPoint`, `targetPoints` and `nextPoint`. The page then shows it flat. With more than 3 coordinates, only the first 3 are plotted.

Functions that the page adds:

- `createSlider(label, min, max, start, {step: 0.01, display: "inline"})` returns the slider's number. Use it in the initialization code. The last argument is optional, and the step is 0.01 without it. Every slider needs its own label. Set `step: 1` for whole numbers.
- `approximateEquidistantPointsOnSphere(count, dimensions)` returns `count` points spread around a sphere of radius 1, one per row. Multiply it to scale it. In 2 dimensions it gives a regular polygon. In 3, the counts 4, 6, 8, 12 and 20 give the regular solids.
- `math` is the MathJS library itself. The page's own examples call functions through it, like `math.randomInt()`, but in new code leave out `math.`: some functions count from 0 with it.
- `write("label:", value)` prints text on the page, for debugging. Take it out when you are done, since it runs for every point.

## Speed

The next point code runs for every point, so keep it short. Compute everything that doesn't change, such as rotation matrices, colors and tables, in the initialization code.

## Examples

### Pentagon that never picks the same target twice in a row (2D, a color for each target)

Initialization code:

```
targetsCount = createSlider("Targets", 3, 12, 5, {step: 1, display: "inline"})
howFar = createSlider("How far to go toward the target", 0, 1.4, 0.55)
pointsCount = 100000
targetPoints = approximateEquidistantPointsOnSphere(targetsCount, 2) * 500
currentPoint = [0, 0]
previousTarget = 1
# one color per target, going around the color wheel
wave(turn) = 127 + 127 * cos(2 * pi * turn)
turns = (1:targetsCount) / targetsCount
colors = matrixFromColumns(map(turns, wave), map(turns - 1/3, wave), map(turns - 2/3, wave))
```

Code to calculate the next point:

```
# move on by 1 to targetsCount - 1 places, so never back to the same target
target = mod(previousTarget - 1 + randomInt(1, targetsCount), targetsCount) + 1
nextPoint = currentPoint + (targetPoints[target, :] - currentPoint) * howFar
nextPointColor = colors[target, :]
previousTarget = target
```

### Barnsley fern (2D, random choice with unequal chances, no targets)

Initialization code:

```
pointsCount = 100000
targetPoints = []
curl = createSlider("Curl", -0.1, 0.1, 0.04, {step: 0.005})
# each row is one rule: x' = a*x + b*y, y' = c*x + d*y + f
rules = [
  [0, 0, 0, 0.16, 0],
  [0.85, curl, -curl, 0.85, 1.6],
  [0.2, -0.26, 0.23, 0.22, 1.6],
  [-0.15, 0.28, 0.26, 0.24, 0.44]
]
chances = [0.01, 0.85, 0.07, 0.07]
# the fern's own small coordinates, scaled up for plotting
toPlot(q) = q * 95 - [0, 475]
p = [0, 0]
currentPoint = toPlot(p)
nextPointColor = "lightgreen"
```

Code to calculate the next point:

```
r = rules[pickRandom(1:4, chances), :]
p = [r[1] * p[1] + r[2] * p[2], r[3] * p[1] + r[4] * p[2] + r[5]]
nextPoint = toPlot(p)
```

### Lorenz attractor (3D, not random, colored by height)

Initialization code:

```
pointsCount = 60000
targetPoints = []
rho = createSlider("rho", 0, 60, 28, {step: 0.1})
dt = 0.004
toPlot(q) = (q - [0, 0, 25]) * 18
p = [1, 1, 20]
currentPoint = toPlot(p)
```

Code to calculate the next point:

```
velocity = [10 * (p[2] - p[1]), p[1] * (rho - p[3]) - p[2], p[1] * p[2] - 8/3 * p[3]]
p = p + velocity * dt
nextPoint = toPlot(p)
heat = p[3] / 50
nextPointColor = [255 * heat, 120, 255 * (1 - heat)]
```

## Making a link

A link holds both pieces of code as base64 of JSON. Use only ASCII characters in the code. Make the link by running code, for example Python:

```python
import base64, json, urllib.parse

def chaos_game_link(init_code, next_point_code):
    data = json.dumps({"initCode": init_code, "mainCode": next_point_code})
    code = base64.b64encode(data.encode()).decode()
    return "https://herdrick.github.io/chaos-game/chaos-game-3d.html?code=" + urllib.parse.quote(code, safe="")
```

To read the code in a link that a user gives you, decode the `code` parameter the same way in reverse.

## Fixing errors

The page shows the box and the line of the error, that line, a message, and the values of the variables in it. Ask the user to paste all of that. To check code outside the page, as the `mathjs` skill describes, the scope has to supply the page's variables and functions listed above.

If nothing or almost nothing appears without an error, the usual causes are:

- `nextPoint` is never set, so every point lands in the same place.
- The points are far too small or far too large for the view, or they run off to infinity. Print a few with `write()`.
- The color is too dark for the dark background, or the opacity is 0.
