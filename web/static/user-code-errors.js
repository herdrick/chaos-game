// The part of explaining errors in the user's code that is about the chaos game. The rest is in mathjs-errors.js.
import { ExplainedError, parseStatements, explainError } from './mathjs-errors.js?v=bf3d029';

// For a value that the user's code has set, but that the chaos game can't use
export class WrongValueError extends Error {}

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
      const explained = explainError(math, error, statement, scope, { statements: allStatements, replacements: { write: () => '' } });
      explained.message = explainOwnVariables(error, statement, scope, allStatements) ?? explained.message;
      throw explained;
    }
  }
}

// Some of our variables don't always have a value
function explainOwnVariables(error, statement, scope, allStatements) {
  const [, undefinedName] = error.message.match(/^Undefined symbol (.+)$/) ?? [];
  const isInitialization = statement.source === allStatements[0].source;
  if (isInitialization && ['targetPoints', 'targetPointsLength'].includes(undefinedName)) {
    return `There is no variable called ${undefinedName} yet. Unless you set it yourself, it is made after the initialization code has run.`;
  }

  if (!isInitialization && statement.node.isAssignmentNode && statement.node.object.name === undefinedName) {
    return `There is no variable called ${undefinedName} yet. This line sets it, but also uses it, so it needs a first value in the initialization code.`;
  }

  const isAboutNoValue = error.data?.category === 'wrongType' && error.data.actual?.includes('undefined');
  const clearedName = ['nextPoint', 'nextPointColor'].find(name =>
    name in scope && scope[name] === undefined && statement.node.filter(node => node.isSymbolNode && node.name === name).length > 0);
  if (isAboutNoValue && clearedName) {
    return `${clearedName} has no value here. It is cleared after each point, and what it was is then in ${clearedName.replace('next', 'current')}.`;
  }
  return null;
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
  if (error.source) {
    add('div', `Error in "${error.source}", line ${error.firstLine}:`);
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
  if (showStack) {
    if (error.cause) add('div', `MathJS says: ${error.cause.message}`);
    add('pre', (error.cause ?? error).stack, 'error-stack');
  }
}
