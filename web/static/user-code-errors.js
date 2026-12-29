// Runs the user's MathJS code, and explains what went wrong when it fails.

// MathJS puts this in the messages of syntax errors, like "Value expected (char 33)". We highlight the character instead.
const CHARACTER_POSITION = / \(char \d+\)/;

// An error in the user's code. The message is ours, unless there is nothing better to say than what MathJS says.
// details, all optional:
//   cause      the original error, from MathJS
//   pane       the title of the code pane that the error is in
//   firstLine  the line number of the first line in code
//   code       the lines of the user's code to show
//   highlight  the index in code of the character that is wrong
//   values     the variables that the code uses, like [['howFar', '0.5']]
export class UserCodeError extends Error {
  constructor(message, details = {}) {
    super(message, { cause: details.cause });
    this.name = 'UserCodeError';
    Object.assign(this, details);
  }
}

/* Splits the code of a pane into statements that can be run one by one, so that we know which one failed: MathJS doesn't keep line numbers.
A statement is usually one line, but can be several, ex. when a matrix is spread over lines. */
export function compileUserCode(math, code, pane) {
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
    if (node === null) throw explainSyntaxError(syntaxError, code, pane, start);

    const isEmpty = node.isConstantNode && node.value === undefined; // a blank line or a comment
    if (!isEmpty) {
      statements.push({ pane, node, firstLine: start + 1, code: lines.slice(start, end).join('\n'), compiled: node.compile() });
    }
    start = end;
  }
  return statements;
}

// context, for the error messages:
//   allStatements  the statements of both panes, to be able to point at related code
//   startingPoint  what currentPoint was after the initialization code. Not there yet while that runs.
export function runUserCode(math, statements, scope, context) {
  for (const statement of statements) {
    try {
      statement.compiled.evaluate(scope);
    } catch (error) {
      throw explainError(math, error, statement, scope, context);
    }
  }
}

// Shows a value in a message. Big matrices are cut off.
export function describeValue(math, value) {
  if (value === undefined) return 'undefined';
  const text = math.format(value, { precision: 5 });
  return text.length > 100 ? `${text.slice(0, 100)}...` : text;
}

// Everything goes in as text, never as HTML: messages quote the user's code, which may come from someone else's share link.
export function showUserCodeError(container, error, showStack) {
  const add = (tag, text, className = '') => {
    const element = document.createElement(tag);
    element.textContent = text;
    element.className = className;
    container.append(element);
    return element;
  };

  container.replaceChildren();
  if (error.pane) {
    add('div', `Error in "${error.pane}", line ${error.firstLine}:`);
    const pre = add('pre', '', 'error-message');
    if (error.highlight === undefined) {
      pre.textContent = error.code;
    } else {
      const mark = document.createElement('span');
      mark.className = 'error-highlight';
      const character = error.code[error.highlight];
      mark.textContent = character === undefined || character === '\n' ? ' ' : character;
      pre.append(error.code.slice(0, error.highlight), mark, error.code.slice(error.highlight + (character === '\n' ? 0 : 1)));
    }
  }
  add('div', error.message, 'error-explanation');
  if (error.values?.length) {
    add('div', 'Values used here:');
    add('pre', error.values.map(([name, value]) => `${name} = ${value}`).join('\n'), 'error-message');
  }
  if (error.cause && !error.message.includes(error.cause.message.replace(CHARACTER_POSITION, ''))) {
    add('small', `MathJS says: ${error.cause.message}`);
  }
  if (showStack) {
    add('pre', (error.cause ?? error).stack, 'error-stack');
  }
}

// start: the index of the line where the statement with the error starts
function explainSyntaxError(error, code, pane, start) {
  const message = error.message.replace(CHARACTER_POSITION, '');
  const startOfStatement = code.split('\n').slice(0, start).join('\n').length + (start > 0 ? 1 : 0);
  const position = Math.max((error.char ?? 1) - 1, startOfStatement);
  const endOfLine = code.indexOf('\n', position);
  // When something isn't closed, MathJS reads on, and only trips over a later line
  const hint = code.slice(startOfStatement, position).includes('\n') ? ` Maybe a closing bracket or quote is missing at line ${start + 1}.` : '';
  return new UserCodeError(`${message}.${hint}`, {
    cause: error,
    pane,
    firstLine: start + 1,
    code: code.slice(startOfStatement, endOfLine === -1 ? code.length : endOfLine),
    highlight: position - startOfStatement
  });
}

function explainError(math, error, statement, scope, context) {
  const { allStatements } = context;
  const names = getUsedNames(statement.node);
  const message = explainDifferentDimensions(math, error, names, scope, context)
    ?? explainUnevenRows(math, error, statement, scope)
    ?? explainIndexesCount(math, error, statement, scope)
    ?? explainUndefinedSymbol(error, statement, scope, allStatements)
    ?? explainNoValue(error, names, scope)
    ?? explainIndexOutOfRange(error)
    ?? explainArgumentsCount(error, allStatements)
    ?? `${error.message}${/[.!?]$/.test(error.message) ? '' : '.'}`;

  const values = names
    .filter(name => scope[name] !== scope.math && typeof scope[name] !== 'function' && name in scope)
    .map(name => [name, describeValue(math, scope[name])]);
  return new UserCodeError(message, { cause: error, pane: statement.pane, firstLine: statement.firstLine, code: statement.code, values });
}

function explainDifferentDimensions(math, error, names, scope, { allStatements, startingPoint }) {
  if (!/shape mismatch|Dimension mismatch in multiplication/.test(error.message)) return null;

  const { currentPoint, targetPoints } = scope;
  const pointDimensions = getDimensions(math, currentPoint);
  const targetDimensions = getDimensions(math, targetPoints);
  const usedDimensions = names.map(name => getDimensions(math, scope[name]));
  if (pointDimensions && targetDimensions && pointDimensions !== targetDimensions
      && usedDimensions.includes(pointDimensions) && usedDimensions.includes(targetDimensions)) {
    const problem = `currentPoint is ${pointDimensions}D, but the points in targetPoints are ${targetDimensions}D. They need the same number of coordinates.`;
    const example = `[${Array(targetDimensions).fill(100).join(', ')}]`;
    // After the first point, currentPoint is whatever nextPoint was
    if (startingPoint !== undefined && currentPoint !== startingPoint) {
      return `${problem} currentPoint is the previous nextPoint, so set nextPoint to a ${targetDimensions}D point, like ${example}.`;
    }
    const setter = findAssignments('currentPoint', allStatements).at(-1);
    return setter
      ? `${problem} To fix that, change line ${setter.firstLine} of "${setter.pane}" to a ${targetDimensions}D starting point, like: currentPoint = ${example}`
      : `${problem} Your code doesn't set currentPoint, so it started as a random 3D point. To fix that, add this to the initialization code: currentPoint = ${example}`;
  }
  return "This combines vectors or matrices with sizes that don't fit together.";
}

// ex. a 2D and a 3D target in the same matrix
function explainUnevenRows(math, error, { node }, scope) {
  if (error.name !== 'DimensionError') return null;
  for (const matrix of node.filter(child => child.isArrayNode)) {
    // A row is written out, or it's a variable
    const lengths = matrix.items.map(row => row.isArrayNode ? row.items.length : getDimensions(math, scope[row.name]) ?? 0);
    const other = lengths.findIndex(length => length !== lengths[0]);
    if (other > 0) {
      const count = length => length === 0 ? 'is a single value' : `has ${length} ${length === 1 ? 'number' : 'numbers'}`;
      return `All rows of a matrix need the same length, but row 1 ${count(lengths[0])} and row ${other + 1} ${count(lengths[other])}.`;
    }
  }
  return null;
}

// ex. targetPoints[1] instead of targetPoints[1, :]
function explainIndexesCount(math, error, { node }, scope) {
  // It's the second kind of error when the extra index is ":"
  if (error.name !== 'DimensionError' && !error.data?.actual?.includes('undefined')) return null;
  for (const { object, index } of node.filter(child => child.isAccessorNode && child.object.isSymbolNode)) {
    const value = scope[object.name];
    if (!math.isMatrix(value)) continue;
    const dimensions = value.size().length;
    if (dimensions === index.dimensions.length) continue;
    if (dimensions === 1) return `${object.name} is a list, so it needs one index, like ${object.name}[1].`;
    if (dimensions === 2) return `${object.name} is a matrix, so it needs a row and a column, like ${object.name}[1, 2]. Use ":" to get all of them: ${object.name}[1, :] is the first row.`;
  }
  return null;
}

function explainUndefinedSymbol(error, statement, scope, allStatements) {
  const match = error.message.match(/^Undefined (symbol|function) (.+)$/);
  if (!match) return null;
  const [, kind, name] = match;

  if (name === 'end') {
    return '"end" and ":" only work in square brackets right after a matrix, like targetPoints[2, :] or targetPoints[end, 1]. They don\'t work in subset().';
  }
  if (!/^\w+$/.test(name)) return `MathJS doesn't know what "${name}" means here.`;

  const problem = `There is no ${kind === 'function' ? 'function' : 'variable'} called ${name}`;
  const isInitialization = statement.pane === allStatements[0].pane;
  if (isInitialization && ['targetPoints', 'targetPointsLength'].includes(name)) {
    return `${problem} yet. Unless you set it yourself, it is made after the initialization code has run.`;
  }
  const setter = findAssignments(name, allStatements)[0];
  if (setter && setter !== statement) {
    return `${problem} yet. It is set later, at line ${setter.firstLine} of "${setter.pane}".`;
  }
  if (setter) {
    return `${problem} yet. This line sets it, but also uses it, so it needs a first value${isInitialization ? ' before this line' : ' in the initialization code'}.`;
  }
  const similarName = findSimilarName(name, Object.keys(scope));
  return similarName ? `${problem}. Did you mean ${similarName}?` : `${problem}.`;
}

// Variables can exist without having a value. MathJS then complains about the type of an argument.
function explainNoValue(error, names, scope) {
  if (error.data?.category !== 'wrongType' || !error.data.actual?.includes('undefined')) return null;
  const name = names.find(name => name in scope && scope[name] === undefined);
  if (!name) return null;
  const isReset = ['nextPoint', 'nextPointColor'].includes(name);
  return isReset
    ? `${name} has no value here. It is cleared after each point, and what it was is then in ${name.replace('next', 'current')}.`
    : `${name} has no value here.`;
}

function explainIndexOutOfRange(error) {
  if (error.name !== 'IndexError' || typeof error.index !== 'number') return null;
  if (error.index < 1) return `There is no item number ${error.index}: MathJS counts from 1.`;
  // max is one past the last item
  return `There is no item number ${error.index} here: the last one is number ${error.max - 1}.`;
}

// This error can come from deep inside functions that the user wrote, so say which one it is and where to find it
function explainArgumentsCount(error, allStatements) {
  if (!['tooFewArgs', 'tooManyArgs'].includes(error.data?.category)) return null;
  const name = error.data.fn;
  const setter = findAssignments(name, allStatements).find(({ node }) => node.isFunctionAssignmentNode);
  if (!setter) return null;
  return `${name}() is called with too ${error.data.category === 'tooFewArgs' ? 'few' : 'many'} arguments. It is defined as ${name}(${setter.node.params.join(', ')}), at line ${setter.firstLine} of "${setter.pane}".`;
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

// 3 for a 3D point, and also for a matrix with 3D points in its rows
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
