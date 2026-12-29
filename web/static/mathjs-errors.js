/* Explains errors of MathJS expressions like a debugger would: where it failed, with which values, and what is wrong with them.
Nothing here runs until there is an error, except parseStatements().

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
//   code       the statement that failed. If it failed inside of a function, that's the definition of the function.
//   highlight  [start, end] of the part of code that failed, if known
//   values     the values that the failed part uses, like [['x', '0.5']]
//   calls      if it failed inside of a function: the statements that led there, innermost first
//   node       the MathJS node of the part that failed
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
  statements    all statements that share the scope, to be able to look into functions and to point at related code
  replacements  to find the cause, parts of the statement are evaluated again. These functions are used instead of the ones in the scope,
                ex. { print: () => {} } for a function that has a visible effect. */
export function explainError(math, error, statement, scope, { statements = [statement], replacements = {} } = {}) {
  // Evaluating again happens on a copy of the variables
  const copy = new Map([...getEntries(scope), ...Object.entries(replacements)]);
  const found = findFailure(statement.node, { variables: copy, statement, calls: [] }, statements);
  // If it now fails differently, ex. because of a random number, then we only know the statement
  const isSameError = found && evaluate(found.node, found.variables).error?.message === error.message;
  const failure = isSameError ? found : { node: statement.node, variables: copy, statement, calls: [] };

  const { node, variables, calls } = failure;
  const { source, firstLine, code } = failure.statement;
  const details = { cause: error, source, firstLine, code, calls, node };
  if (isSameError) details.highlight = findInCode(math, node, failure.statement);

  const shapes = explainShapes(math, error, failure);
  if (shapes) return new ExplainedError(shapes.message, { ...details, values: shapes.values });

  const names = getUsedNames(node);
  const message = explainUnevenRows(math, error, node, variables)
    ?? explainIndexesCount(math, error, node, variables)
    ?? explainUndefinedSymbol(error, failure.statement, variables, statements)
    ?? explainNoValue(error, names, variables)
    ?? explainIndexOutOfRange(error)
    ?? explainArgumentsCount(error, statements)
    ?? `${error.message}${/[.!?]$/.test(error.message) ? '' : '.'}`;

  const values = names
    .map(name => [name, variables.get(name)])
    .filter(([, value]) => value !== undefined && typeof value !== 'function' && value !== math)
    .map(([name, value]) => [name, formatValue(math, value)]);
  return new ExplainedError(message, { ...details, values });
}

// A short text for a value. If a matrix is too long, it's only the size.
export function formatValue(math, value) {
  if (value === undefined) return 'undefined';
  const text = math.format(value, { precision: 5 });
  if (text.length <= 80) return text;
  return math.isMatrix(value) ? `${value.size().join(' × ')} ${value.size().length === 1 ? 'numbers' : 'matrix'}` : `${text.slice(0, 80)}...`;
}

// start: the index of the line where the statement with the error starts
function explainSyntaxError(error, code, source, start) {
  const message = error.message.replace(CHARACTER_POSITION, '');
  const startOfStatement = code.split('\n').slice(0, start).join('\n').length + (start > 0 ? 1 : 0);
  const position = Math.max((error.char ?? 1) - 1, startOfStatement);
  const endOfLine = code.indexOf('\n', position);
  // When something isn't closed, MathJS reads on, and only trips over a later line
  const hint = code.slice(startOfStatement, position).includes('\n') ? ` Maybe a bracket or quote isn't closed.` : '';
  return new ExplainedError(`${message}.${hint}`, {
    cause: error,
    source,
    firstLine: start + 1,
    code: code.slice(startOfStatement, endOfLine === -1 ? code.length : endOfLine),
    highlight: [position - startOfStatement, position - startOfStatement + 1]
  });
}

// ex. [1, 2] - [1, 2, 3]
function explainShapes(math, error, { node, variables }) {
  if (!/mismatch|same length|equal length/i.test(error.message) || !(node.isOperatorNode || node.isFunctionNode)) return null;

  const operands = node.args
    .map(arg => ({ node: arg, text: getText(arg), value: evaluate(arg, variables).value }))
    .filter(({ value }) => math.isMatrix(value))
    .map(operand => ({ ...operand, size: operand.value.size() }));
  const [first, ...rest] = operands;
  const other = rest.find(({ size }) => String(size) !== String(first.size));
  if (!other) return null;

  const count = (number, unit) => `${number} ${unit}${number === 1 ? '' : 's'}`;
  const isMultiplication = /in multiplication/.test(error.message);
  const describe = ({ size }, unit) => {
    if (size.length === 1) return `has ${count(size[0], 'number')}`;
    // For a multiplication, the columns on the left have to match the rows on the right
    if (isMultiplication) return `has ${count(unit === 'row' ? size[0] : size.at(-1), unit)}`;
    return `is ${size.join(' × ')}`;
  };
  return {
    message: `Shapes don't match: ${first.text} ${describe(first, 'column')}, but ${other.text} ${describe(other, 'row')}.`,
    values: operands
      .filter(({ node }) => !node.isArrayNode) // it's written out in the code already
      .map(({ text, value }) => [text, formatValue(math, value)])
  };
}

// Returns { value } or { error }
function evaluate(node, variables) {
  try {
    return { value: node.compile().evaluate(variables) };
  } catch (error) {
    return { error };
  }
}

/* Finds the innermost part of a node that fails while everything that goes into it works. Also looks into functions that the statements define.
place and the result have the same form, but the result also has the node:
  variables, statement: where the node is
  calls: the statements that led there, innermost first
Returns null if nothing fails. */
function findFailure(node, place, statements) {
  const { variables, statement, calls } = place;
  const search = child => findFailure(child, place, statements);

  if (node.isBlockNode) return findFirst(node.blocks, block => search(block.node));
  if (!evaluate(node, variables).error) return null;
  if (node.isParenthesisNode) return search(node.content);
  if (node.isConditionalNode) {
    return search(node.condition) ?? search(evaluate(node.condition, variables).value ? node.trueExpr : node.falseExpr);
  }

  let parts = [];
  if (node.isAssignmentNode) parts = [node.value];
  if (node.isArrayNode) parts = node.items;
  if (node.isOperatorNode || node.isFunctionNode) parts = node.args;
  // "end" only works inside of the brackets, so indexes with it can't be evaluated on their own
  if (node.isAccessorNode) parts = [node.object, ...node.index.dimensions.filter(index => !getUsedNames(index).includes('end'))];
  const failedPart = findFirst(parts, search);
  if (failedPart) return failedPart;

  const setter = node.isFunctionNode && findAssignments(node.fn.name, statements).find(({ node }) => node.isFunctionAssignmentNode);
  if (setter && setter.node.params.length === node.args.length) {
    const inner = new Map(variables);
    setter.node.params.forEach((param, i) => inner.set(param, evaluate(node.args[i], variables).value));
    return findFailure(setter.node.expr, { variables: inner, statement: setter, calls: [statement, ...calls] }, statements);
  }
  return { node, ...place };
}

// The first result of calling find on each item that isn't null
function findFirst(items, find) {
  for (const item of items) {
    const result = find(item);
    if (result) return result;
  }
  return null;
}

/* Returns [start, end] of a node in the code of its statement, or undefined if it can't be found.
MathJS nodes don't know where they came from. So this tries which parts of the code give the same node when parsed. */
function findInCode(math, node, statement) {
  const tokens = [...statement.code.matchAll(/#.*|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[\p{L}_$][\p{L}\d_$]*|\d[\d.]*(?:[eE][+-]?\d+)?|\S/gu)]
    .filter(([text]) => !text.startsWith('#'))
    .map(match => [match.index, match.index + match[0].length]);
  if (tokens.length > 150) return undefined; // it would take too long

  const normalize = node => {
    const withoutParentheses = node => node.transform(child => child.isParenthesisNode ? withoutParentheses(child.content) : child);
    return withoutParentheses(node).toString({ parenthesis: 'all' });
  };
  const parse = code => {
    try {
      return math.parse(code);
    } catch (error) {
      return null;
    }
  };
  const { code } = statement;
  const wanted = normalize(node);
  const whole = normalize(statement.node);

  const places = [];
  for (let i = 0; i < tokens.length; i++) {
    for (let j = i; j < tokens.length; j++) {
      const [start, end] = [tokens[i][0], tokens[j][1]];
      const part = parse(code.slice(start, end));
      if (!part || part.isParenthesisNode || normalize(part) !== wanted) continue;
      // In "a * b + c", "b + c" isn't a part of its own: with parentheses around it, it would mean something else
      const changed = parse(`${code.slice(0, start)}(${code.slice(start, end)})${code.slice(end)}`);
      if (changed && normalize(changed) === whole) places.push([start, end]);
    }
  }

  // The same code can be there more than once
  const sameNodes = [];
  statement.node.traverse((child, path, parent) => {
    const isName = path === 'fn' || (path === 'object' && parent.isAssignmentNode);
    if (!isName && !child.isParenthesisNode && !child.isIndexNode && normalize(child) === wanted) sameNodes.push(child);
  });
  return places.length === sameNodes.length ? places[sameNodes.indexOf(node)] : undefined;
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
      return `Rows need the same length, but row 1 ${count(lengths[0])} and row ${other + 1} ${count(lengths[other])}.`;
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
    if (dimensions === 2) return `${object.name} is a matrix, so it needs a row and a column, like ${object.name}[1, 2] or ${object.name}[1, :].`;
  }
  return null;
}

function explainUndefinedSymbol(error, statement, variables, statements) {
  const match = error.message.match(/^Undefined (symbol|function) (.+)$/);
  if (!match) return null;
  const [, kind, name] = match;

  if (name === 'end') return '":" and "end" only work in square brackets after a matrix, like M[2, :].';
  if (!/^\w+$/.test(name)) return `Unexpected "${name}".`;

  const setter = findAssignments(name, statements)[0];
  if (setter === statement) return `${name} has no value yet.`;
  if (setter) return `${name} has no value yet. It is set at ${getPlace(setter)}.`;
  const similarName = findSimilarName(name, [...variables.keys()]);
  return `There is no ${kind === 'function' ? 'function' : 'variable'} called ${name}.${similarName ? ` Did you mean ${similarName}?` : ''}`;
}

// Variables can exist without having a value. MathJS then complains about the type of an argument.
function explainNoValue(error, names, variables) {
  if (error.data?.category !== 'wrongType' || !error.data.actual?.includes('undefined')) return null;
  const name = names.find(name => variables.has(name) && variables.get(name) === undefined);
  return name ? `${name} has no value.` : null;
}

function explainIndexOutOfRange(error) {
  if (error.name !== 'IndexError' || typeof error.index !== 'number') return null;
  // max is one past the last item
  return error.index < 1 ? `There is no item ${error.index}. The first one is 1.` : `There is no item ${error.index}. The last one is ${error.max - 1}.`;
}

function explainArgumentsCount(error, statements) {
  if (!['tooFewArgs', 'tooManyArgs'].includes(error.data?.category)) return null;
  const name = error.data.fn;
  const setter = findAssignments(name, statements).find(({ node }) => node.isFunctionAssignmentNode);
  if (!setter) return null;
  return `${name}() has too ${error.data.category === 'tooFewArgs' ? 'few' : 'many'} arguments. It needs: ${setter.node.params.join(', ')}.`;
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
