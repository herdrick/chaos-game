/* Explains errors of MathJS expressions in plain words, with the line number, the values that were used, and often how to fix it.

This only knows about MathJS, not about the chaos game, so that it can be used elsewhere or be contributed to MathJS. Usage:

  const statements = parseStatements(math, code);  // throws an ExplainedError if there is a syntax error
  for (const statement of statements) {
    try {
      statement.compiled.evaluate(scope);
    } catch (error) {
      throw explainError(math, error, statement, scope);
    }
  }
*/

// MathJS puts this in the messages of syntax errors, like "Value expected (char 33)". We highlight the character instead.
const CHARACTER_POSITION = / \(char \d+\)/;

// The message is ours, unless there is nothing better to say than what MathJS says.
// details:
//   cause      the original error, from MathJS
//   source     the name of the code that the error is in, if it was given to parseStatements()
//   firstLine  the line number of the first line in code
//   code       the statement that failed
//   highlight  for a syntax error, the index in code of the character that is wrong
//   values     the variables that the statement uses, like [['x', '0.5']]
export class ExplainedError extends Error {
  constructor(message, details) {
    super(message, { cause: details.cause });
    this.name = 'ExplainedError';
    Object.assign(this, details);
  }
}

/* Splits code into statements that can be run one by one, so that we know which one failed: MathJS doesn't keep line numbers.
A statement is usually one line, but can be several, ex. when a matrix is spread over lines.
source: optional name for the code, for when there are several pieces of code that share variables */
export function parseStatements(math, code, source) {
  const lines = code.split('\n');
  let syntaxError = null;
  try {
    math.parse(code);
  } catch (error) {
    syntaxError = error;
  }

  const statements = [];
  let start = 0;
  while (start < lines.length) {
    // Take more lines until it's a complete statement
    let node = null;
    let end = start;
    while (node === null && end < lines.length) {
      end++;
      try {
        node = math.parse(lines.slice(start, end).join('\n'));
      } catch (error) {
        // incomplete, or it has the syntax error
      }
    }
    if (node === null) throw explainSyntaxError(syntaxError, code, source, start);

    const isEmpty = node.isConstantNode && node.value === undefined; // a blank line or a comment
    if (!isEmpty) {
      statements.push({ source, node, firstLine: start + 1, code: lines.slice(start, end).join('\n'), compiled: node.compile() });
    }
    start = end;
  }
  return statements;
}

/* Returns an ExplainedError for an error that MathJS threw when it evaluated a statement.
options:
  statements    all statements that share the scope, to be able to point at related code
  replacements  to find the cause, parts of the statement may be evaluated again. These functions are used instead of the ones in the scope,
                ex. { print: () => {} } for a function that has a visible effect. */
export function explainError(math, error, statement, scope, { statements = [statement], replacements = {} } = {}) {
  const { node, source, firstLine, code } = statement;
  const where = { cause: error, source, firstLine, code };
  const shapes = explainShapes(math, error, node, scope, statements, replacements);
  if (shapes) return new ExplainedError(shapes.message, { ...where, values: shapes.values });

  const variables = new Map(getEntries(scope));
  const names = getUsedNames(node);
  const message = explainUnevenRows(math, error, node, variables)
    ?? explainIndexesCount(math, error, node, variables)
    ?? explainUndefinedSymbol(error, statement, variables, statements)
    ?? explainNoValue(error, names, variables)
    ?? explainIndexOutOfRange(error)
    ?? explainArgumentsCount(error, statements)
    ?? `${error.message}${/[.!?]$/.test(error.message) ? '' : '.'}`;

  const values = names
    .filter(name => variables.has(name) && typeof variables.get(name) !== 'function' && variables.get(name) !== math)
    .map(name => [name, formatValue(math, variables.get(name))]);
  return new ExplainedError(message, { ...where, values });
}

// A short text for a value. Big matrices are cut off.
export function formatValue(math, value) {
  if (value === undefined) return 'undefined';
  const text = math.format(value, { precision: 5 });
  return text.length > 100 ? `${text.slice(0, 100)}...` : text;
}

// start: the index of the line where the statement with the error starts
function explainSyntaxError(error, code, source, start) {
  const message = error.message.replace(CHARACTER_POSITION, '');
  const startOfStatement = code.split('\n').slice(0, start).join('\n').length + (start > 0 ? 1 : 0);
  const position = Math.max((error.char ?? 1) - 1, startOfStatement);
  const endOfLine = code.indexOf('\n', position);
  // When something isn't closed, MathJS reads on, and only trips over a later line
  const hint = code.slice(startOfStatement, position).includes('\n') ? ` Maybe a closing bracket or quote is missing at line ${start + 1}.` : '';
  return new ExplainedError(`${message}.${hint}`, {
    cause: error,
    source,
    firstLine: start + 1,
    code: code.slice(startOfStatement, endOfLine === -1 ? code.length : endOfLine),
    highlight: position - startOfStatement
  });
}

// ex. [1, 2] - [1, 2, 3]. MathJS doesn't say which values it is about, so find the operation that failed and look at them.
function explainShapes(math, error, node, scope, statements, replacements) {
  if (!/mismatch|same length|equal length/i.test(error.message)) return null;

  // Finding it means running parts of the statement again. That happens on a copy of the variables.
  const variables = new Map([...getEntries(scope), ...Object.entries(replacements)]);
  const failed = findFailedOperation(node, variables, statements);
  if (!failed) return null;

  const operands = failed.node.args.map(arg => ({ node: arg, text: getText(arg), value: evaluate(arg, failed.variables).value }))
    .filter(({ value }) => math.isMatrix(value));
  const [first, ...rest] = operands;
  const other = rest.find(({ value }) => String(value.size()) !== String(first.value.size()));
  if (!other) return null;

  const shape = value => {
    const size = value.size();
    return size.length === 1 ? `a list of ${size[0]} ${size[0] === 1 ? 'number' : 'numbers'}` : `a ${size.join(' × ')} matrix`;
  };
  const isOperator = failed.node.isOperatorNode;
  const name = isOperator ? `"${failed.node.op}"` : `${getText(failed.node.fn)}()`;
  let message = `Shapes don't match: ${first.text} is ${shape(first.value)}, but ${other.text} is ${shape(other.value)}.`;
  if (/shape mismatch/.test(error.message)) {
    message += ` ${name} works number by number, so it needs the same shape on both sides.`;
  } else if (/in multiplication/.test(error.message)) {
    const [left, right] = [first.value.size(), other.value.size()];
    message += left.length === 1 && right.length === 1
      ? ` ${name} needs lists of the same length.`
      : ` ${name} needs as many columns on the left (here ${left.at(-1)}) as rows on the right (here ${right[0]}).`;
  }
  if (failed.inFunction) {
    message += ` This happens inside ${failed.inFunction.definition}, at ${getPlace(failed.inFunction.statement)}.`;
  }
  const values = operands
    .filter(({ node }) => !node.isArrayNode) // it's written out in the code already
    .map(({ node, text, value }) => {
      // For a parameter of a function, also say what was passed: "p = currentPoint = [1, 2, 3]"
      const passed = node.isSymbolNode && failed.inFunction?.passed.get(node.name);
      return [passed && passed !== text ? `${text} = ${passed}` : text, formatValue(math, value)];
    });
  return { message, values };
}

// Returns { value } or { error }
function evaluate(node, variables) {
  try {
    return { value: node.compile().evaluate(variables) };
  } catch (error) {
    return { error };
  }
}

/* Finds the innermost operation or function call that fails while everything that goes into it works.
Returns { node, variables, inFunction }, or null if there is none. inFunction is there if it's inside of a function that the expression defines:
{ definition, statement, passed }, where passed has the code of the argument for each parameter. */
function findFailedOperation(node, variables, statements, inFunction = null) {
  const search = child => findFailedOperation(child, variables, statements, inFunction);

  if (node.isBlockNode) return findFirst(node.blocks, block => search(block.node));
  if (!evaluate(node, variables).error) return null;
  if (node.isParenthesisNode) return search(node.content);
  if (node.isAssignmentNode) return search(node.value);
  if (node.isAccessorNode) return search(node.object);
  if (node.isArrayNode) return findFirst(node.items, search);
  if (node.isConditionalNode) {
    return search(node.condition) ?? search(evaluate(node.condition, variables).value ? node.trueExpr : node.falseExpr);
  }
  if (!node.isOperatorNode && !node.isFunctionNode) return null;

  const failedArgument = findFirst(node.args, search);
  if (failedArgument) return failedArgument;

  // In a function that the expression defines, look further in there
  const setter = node.isFunctionNode && findAssignments(node.fn.name, statements).find(statement => statement.node.isFunctionAssignmentNode);
  if (setter) {
    const { params, expr } = setter.node;
    const inner = new Map(variables);
    const passed = new Map();
    params.forEach((param, i) => {
      if (!node.args[i]) return;
      inner.set(param, evaluate(node.args[i], variables).value);
      passed.set(param, getText(node.args[i]));
    });
    return findFailedOperation(expr, inner, statements, { definition: getText(setter.node), statement: setter, passed });
  }
  return { node, variables, inFunction };
}

// The first result of calling find on each item that isn't null
function findFirst(items, find) {
  for (const item of items) {
    const result = find(item);
    if (result) return result;
  }
  return null;
}

function getText(node) {
  // MathJS turns ":" into "1:end"
  return (node.isParenthesisNode ? node.content : node).toString().replace(/\b1:end\b/g, ':');
}

// ex. [[1, 2], [1, 2, 3]]
function explainUnevenRows(math, error, node, variables) {
  if (error.name !== 'DimensionError') return null;
  for (const matrix of node.filter(child => child.isArrayNode)) {
    // A row is written out, or it's a variable
    const lengths = matrix.items.map(row => row.isArrayNode ? row.items.length : getDimensions(math, variables.get(row.name)) ?? 0);
    const other = lengths.findIndex(length => length !== lengths[0]);
    if (other > 0) {
      const count = length => length === 0 ? 'is a single value' : `has ${length} ${length === 1 ? 'number' : 'numbers'}`;
      return `All rows of a matrix need the same length, but row 1 ${count(lengths[0])} and row ${other + 1} ${count(lengths[other])}.`;
    }
  }
  return null;
}

// ex. M[1] instead of M[1, :]
function explainIndexesCount(math, error, node, variables) {
  // It's the second kind of error when the extra index is ":"
  if (error.name !== 'DimensionError' && !error.data?.actual?.includes('undefined')) return null;
  for (const { object, index } of node.filter(child => child.isAccessorNode && child.object.isSymbolNode)) {
    const value = variables.get(object.name);
    if (!math.isMatrix(value)) continue;
    const dimensions = value.size().length;
    if (dimensions === index.dimensions.length) continue;
    if (dimensions === 1) return `${object.name} is a list, so it needs one index, like ${object.name}[1].`;
    if (dimensions === 2) return `${object.name} is a matrix, so it needs a row and a column, like ${object.name}[1, 2]. Use ":" to get all of them: ${object.name}[1, :] is the first row.`;
  }
  return null;
}

function explainUndefinedSymbol(error, statement, variables, statements) {
  const match = error.message.match(/^Undefined (symbol|function) (.+)$/);
  if (!match) return null;
  const [, kind, name] = match;

  if (name === 'end') {
    return '"end" and ":" only work in square brackets right after a matrix, like M[2, :] or M[end, 1]. They don\'t work in subset().';
  }
  if (!/^\w+$/.test(name)) return `MathJS doesn't know what "${name}" means here.`;

  const problem = `There is no ${kind === 'function' ? 'function' : 'variable'} called ${name}`;
  const setter = findAssignments(name, statements)[0];
  if (setter === statement) return `${problem} yet. This line sets it, but also uses it, so it needs a first value before that.`;
  if (setter) return `${problem} yet. It is set later, at ${getPlace(setter)}.`;
  const similarName = findSimilarName(name, [...variables.keys()]);
  return similarName ? `${problem}. Did you mean ${similarName}?` : `${problem}.`;
}

// Variables can exist without having a value. MathJS then complains about the type of an argument.
function explainNoValue(error, names, variables) {
  if (error.data?.category !== 'wrongType' || !error.data.actual?.includes('undefined')) return null;
  const name = names.find(name => variables.has(name) && variables.get(name) === undefined);
  return name ? `${name} has no value here.` : null;
}

function explainIndexOutOfRange(error) {
  if (error.name !== 'IndexError' || typeof error.index !== 'number') return null;
  if (error.index < 1) return `There is no item number ${error.index}: MathJS counts from 1.`;
  // max is one past the last item
  return `There is no item number ${error.index} here: the last one is number ${error.max - 1}.`;
}

// This error can come from deep inside functions that the expression defines, so say which one it is and where to find it
function explainArgumentsCount(error, statements) {
  if (!['tooFewArgs', 'tooManyArgs'].includes(error.data?.category)) return null;
  const name = error.data.fn;
  const setter = findAssignments(name, statements).find(({ node }) => node.isFunctionAssignmentNode);
  if (!setter) return null;
  return `${name}() is called with too ${error.data.category === 'tooFewArgs' ? 'few' : 'many'} arguments. It is defined as ${name}(${setter.node.params.join(', ')}), at ${getPlace(setter)}.`;
}

// The names of all variables and functions that the code uses, except the ones it only sets
function getUsedNames(node) {
  const names = new Set();
  node.traverse((child, path, parent) => {
    const isOnlySet = parent?.isAssignmentNode && path === 'object' && !parent.index;
    if (child.isSymbolNode && !isOnlySet) names.add(child.name);
  });
  return [...names];
}

function findAssignments(name, statements) {
  return statements.filter(({ node }) => node.filter(child =>
    (child.isAssignmentNode && !child.index && child.object.name === name) || (child.isFunctionAssignmentNode && child.name === name)
  ).length > 0);
}

// How many numbers are in a list, or in each row of a matrix
function getDimensions(math, value) {
  return math.isMatrix(value) ? value.size().at(-1) : undefined;
}

function findSimilarName(name, candidates) {
  let best = null;
  let bestDistance = Math.min(3, name.length / 2); // anything farther off isn't similar
  for (const candidate of candidates) {
    const distance = getEditDistance(name.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

// Levenshtein distance: how many characters have to be added, removed or replaced to get from a to b
function getEditDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length];
}

// A scope can be a Map or an object
function getEntries(scope) {
  return scope instanceof Map ? [...scope] : Object.entries(scope);
}

// ex. line 3, or line 3 of "Initialization code"
function getPlace({ firstLine, source }) {
  return `line ${firstLine}${source ? ` of "${source}"` : ''}`;
}
