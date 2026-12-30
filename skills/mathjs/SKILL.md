---
name: mathjs
description: Writes and fixes code in the MathJS (math.js) expression language, the text that math.evaluate(), math.parse() and math.parser() take. Use when writing formulas or scripts for an app that lets people enter MathJS expressions, or when a MathJS expression gives an error or a wrong result.
license: Apache-2.0
---

# The MathJS expression language

This is about the expression language of [MathJS](https://mathjs.org/docs/expressions/syntax.html), version 15: the text that goes into `math.evaluate("...")`. It looks like JavaScript but **it is not JavaScript**, and most mistakes come from writing JavaScript. It isn't about calling MathJS from JavaScript code, where indexes count from 0.

An app that takes MathJS code usually adds its own variables and functions. Find out what those are before writing code for it.

## Not like JavaScript

| Don't write | Write |
| - | - |
| `const x = 1`, `let x = 1` | `x = 1` |
| `// comment` | `# comment` |
| `x += 1`, `x++` | `x = x + 1` |
| `a && b`, `a \|\| b`, `!a` | `a and b`, `a or b`, `not a` |
| `if (a) x = 1; else x = 2` | `x = a ? 1 : 2` |
| `(x) => x * 2`, `function f(x) {...}` | `f(x) = x * 2` |
| `for`, `while` | `map`, `sum`, ranges like `1:10`, or a function that calls itself |
| `v[0]` | `v[1]` |
| `m[i]`, `m[i][j]` for a matrix | `m[i, :]`, `m[i, j]` |
| `v.length` | `size(v)[1]` or `count(v)` |
| `Math.sin(x)`, `Math.PI` | `sin(x)`, `pi` |
| `s == "a"` for text | `compareText(s, "a") == 0`, or use numbers instead of text |

- There are no `if` statements, loops or `{ }` blocks. A function is a single expression: it can't contain several statements or local variables. Split it into several functions, or do the steps at the top level.
- One statement per line, or separate them with `;`. A line can continue inside `( )` or `[ ]`, or after an operator. It can't continue by starting the next line with an operator: that starts a new statement.
- To change a variable only sometimes, give it its own value otherwise: `x = a ? x + 1 : x`.
- A condition over several lines needs `?` and `:` at the ends of the lines, not at the starts.

## Lists and matrices

- Indexes start at 1. `v[end]` is the last element. Ranges include both ends: `1:3` is `[1, 2, 3]`.
- `m[2, :]` is row 2 as a plain list. `m[:, 1]` is column 1.
- `+` and `-` work on whole lists, and with a number: `[1, 2] + 1` is `[2, 3]`. The lists must have the same length.
- A matrix plus a list adds the list to every row: `[[1, 2], [3, 4]] + [0, 10]` is `[[1, 12], [3, 14]]`. `-`, `.*` and `./` work the same way.
- `*` between two lists is the dot product, which gives a single number. For element by element, use `.*`, `./` and `.^`.
- A number times a list, and a list divided by a number, work as expected.
- `matrix * vector` and `vector * matrix` are matrix products. For the usual rotation matrices write `matrix * vector`.
- `sin`, `cos`, `exp`, `sqrt` and such don't take lists. Use `map(v, sin)`. `abs`, `floor` and `round` do take lists.
- `concat([1, 2], [3])` joins lists. `matrixFromRows([1, 2], [3, 4])` makes a matrix. To add a row, use `concat(m, [[5, 6]], 1)`.
- `f(x) = x^2`, then `m = matrixFromColumns(1:5, map(1:5, f))` makes a matrix with one row for each number.
- `map` on a matrix goes through the single numbers, not the rows.
- `map` with a function that returns a list gives a list of lists, **not a matrix**, although it prints like one. Get a row with `m[2]`, not `m[2, :]`. Where a real matrix is needed, use `matrixFromColumns` or `matrixFromRows`.
- Filter with a condition: `v[v > 2]`. The index of the smallest element is `(1:count(v))[v == min(v)][1]`.
- `b = a` doesn't copy a list: changing `b[1]` also changes `a`. Use `b = clone(a)`.

## Useful functions

- Random: `random()`, `random(min, max)`, `randomInt(min, max)` where **`max` is not included**, `pickRandom(list)`, and `pickRandom(list, weights)` for unequal chances. `pickRandom` on a matrix picks a single number, so pick a row like this: `m[randomInt(1, size(m)[1] + 1), :]`.
- Geometry: `norm(v)`, `distance(a, b)`, `dot(a, b)`, `cross(a, b)`, `rotate(v, angle)` for 2D, `rotate(v, angle, axis)` for 3D, `rotationMatrix(angle, axis)`. Angles are in radians.
- `mod(a, b)`, or `a % b`, is never negative when `b` is positive.

## Traps

- **Functions exist both as `range` and as `math.range`, and some behave differently.** The ones with `math.` follow JavaScript: `math.range(1, 5)` leaves out the 5, and `math.map`, `math.concat`, `math.mean` and others count from 0. `math.` works only where the app has put the library in the scope. Leave it out.
- `matrixFromFunction` passes indexes that count from 0, unlike `map`.
- `sqrt`, `log` and powers of negative numbers give complex numbers. If you need real ones, use `abs()` first, or `cbrt(x)` for cube roots.
- `x (2)` calls `x` as a function, so write `x * 2`. `[1 -2]` is `[-1]`, so always use commas.
- `i` and `e` are the imaginary unit and Euler's number until you assign to them.

## Checking code

If you have a shell, run the code before you hand it over:

```
npm install mathjs@15
node -e 'const { create, all } = require("mathjs"); const math = create(all); console.log(math.format(math.evaluate(process.argv[1], { x: 3 })))' 'x^2 + 1'
```

The second argument of `evaluate()` is the scope: the variables and functions that the app supplies. Code with several lines gives a list of the results of its lines.
