// The part of explaining errors in the user's code that is about the chaos game. The rest is in mathjs-errors.js.
import { ExplainedError, parseStatements, explainError } from './mathjs-errors.js?v=e992cd6';

// For a value that the user's code has set, but that the chaos game can't use
export class WrongValueError extends Error {}

// Thrown by fetchText() to stop the code until the text is there, see generateAndDraw(). This is not a mistake in the code.
export class TextNotLoadedYet extends Error {
  constructor(url, loading) {
    super(`fetchText() is still loading ${url}`);
    this.url = url;
    this.loading = loading;
  }
}

export function isUserCodeError(error) {
  return error instanceof ExplainedError || error instanceof WrongValueError;
}

export { parseStatements };

// allStatements: the statements of both panes
export function runUserCode(math, statements, scope, allStatements) {
  for (const statement of statements) {
    try {
      statement.compiled.evaluate(scope);
    } catch (error) {
      if (error instanceof TextNotLoadedYet) throw error;
      const explained = explainError(math, error, statement, scope, { statements: allStatements, replacements: { write: () => '' } });
      explained.message = explainOwnVariables(error, explained, statement, scope, allStatements) ?? explained.message;
      throw explained;
    }
  }
}

// Some of our variables don't always have a value
function explainOwnVariables(error, explained, statement, scope, allStatements) {
  const [, undefinedName] = error.message.match(/^Undefined symbol (.+)$/) ?? [];
  const isInitialization = statement.source === allStatements[0].source;
  if (isInitialization && ['targetPoints', 'targetPointsLength'].includes(undefinedName)) {
    return `${undefinedName} has no value yet. It is set after the initialization code.`;
  }

  if (!isInitialization && statement.node.isAssignmentNode && statement.node.object.name === undefinedName) {
    return `${undefinedName} has no value yet. You may want to set it in the initialization code first.`;
  }

  const isAboutNoValue = error.data?.category === 'wrongType' && error.data.actual?.includes('undefined');
  const clearedName = ['nextPoint', 'nextPointColor', 'nextPointPitch'].find(name =>
    name in scope && scope[name] === undefined && explained.node.filter(node => node.isSymbolNode && node.name === name).length > 0);
  if (isAboutNoValue && clearedName) {
    return `${clearedName} is cleared after each point. Use ${clearedName.replace('next', 'current')}.`;
  }
  return null;
}

// Everything goes in as text, never as HTML: messages quote the user's code, which may come from someone else's share link.
export function showUserCodeError(container, error) {
  const add = (tag, text, className = '') => {
    const element = document.createElement(tag);
    element.textContent = text;
    element.className = className;
    container.append(element);
    return element;
  };

  container.replaceChildren();
  if (error.source) {
    add('div', `Error in "${error.source}", line ${error.firstLine}:`);
    const pre = add('pre', '', 'error-message');
    const [start, end] = error.highlight ?? [0, 0];
    const mark = document.createElement('span');
    if (error.highlight) mark.className = 'error-highlight';
    mark.textContent = error.code.slice(start, end);
    // The error can be at the end of a line, where there is no character to highlight
    if (error.highlight && mark.textContent.trim() === '') {
      mark.textContent = ' ';
      mark.classList.add('error-highlight-empty');
    }
    pre.append(error.code.slice(0, start), mark, error.code.slice(end));
  }
  add('div', error.message, 'error-explanation');
  if (error.values?.length) {
    add('div', error.values.map(([name, value]) => `${name}: ${value}`).join('\n'), 'error-values');
  }
  for (const { source, firstLine, code } of new Set(error.calls)) {
    add('div', `Called from "${source}", line ${firstLine}:`);
    add('pre', code, 'error-message');
  }
}
