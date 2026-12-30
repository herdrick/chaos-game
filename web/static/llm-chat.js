// The "Ask Claude" and "Ask ChatGPT" buttons, and the chat panel that they open. The LLM works the page through the tools in page-tools.js.
import { getGuide } from './page-tools.js?v=473439e';
import { isSignedIn, signIn, signOut, returnFromSignIn, complete } from './openrouter.js?v=185fe56';

const ASSISTANTS = {
  claude: {
    name: 'Claude',
    model: '~anthropic/claude-sonnet-latest',
    ownPlan: 'Or, with a paid Claude plan: install Claude in Chrome, open this page there and ask it. It clicks and types on the page itself.'
  },
  chatgpt: {
    name: 'ChatGPT',
    model: '~openai/gpt-latest',
    ownPlan: 'Or use your ChatGPT plan: open this page in the browser of the ChatGPT desktop app, turn on "Enable site tools" in Settings > Browser > Permissions, and ask there.'
  }
};

const INSTRUCTIONS = `You are in a chat panel on the Interactive Chaos Game page, and your tools work that page. Do what the user asks by using the tools, rather than by telling them what to do.

- Change the code with change_code. Don't paste code into the chat, and don't make links: where the guide below tells you to give the user code or a link, use the tools instead.
- If there is an error, fix it and try again. After a change to the code, use look_at_plot to check that the plot is what the user wanted.
- Each message from the user comes with the state of the page at that moment. The user may have changed it since your last message.
- Use only ASCII characters in the code, because the page's Share button needs that.
- Keep what the user didn't ask you to change.
- Answer in a sentence or two of plain text, without Markdown.

Here is the guide to writing code for the page.

`;

const DONE_TEXTS = {
  read_page: () => 'Read the page',
  change_code: ({ initializationCode, nextPointCode }) =>
    `Changed the ${[initializationCode !== undefined && 'initialization', nextPointCode !== undefined && 'next point'].filter(Boolean).join(' and ')} code`,
  move_sliders: ({ moves }) => moves.map(({ label, value }) => `Moved "${label}" to ${value}`).join(', '),
  click_button: ({ button }) => `Clicked "${button}"`,
  turn_camera: () => 'Turned the camera',
  look_at_plot: () => 'Looked at the plot'
};

// Call this before anything reads the URL. getPageUrl returns a URL that brings back the page as it is now.
export function initLLMChat(tools, getPageUrl) {
  const panel = document.getElementById('llm-chat');
  const find = selector => panel.querySelector(selector);
  const log = find('.llm-log');
  const input = find('textarea');
  const chats = Object.fromEntries(Object.keys(ASSISTANTS).map(id => [id, { messages: [], entries: [] }]));
  let current = null; // a key of ASSISTANTS
  let working = null; // the AbortController of the answer that is being made

  function show() {
    const { name, ownPlan } = ASSISTANTS[current];
    panel.hidden = false;
    find('.llm-title').textContent = name;
    find('.llm-sign-in').hidden = isSignedIn();
    find('.llm-own-plan').textContent = ownPlan;
    find('.llm-sign-out').hidden = !isSignedIn();
    find('form').hidden = !isSignedIn();
    find('.llm-send').hidden = working !== null;
    find('.llm-stop').hidden = working === null;
    input.placeholder = `Ask ${name} to change the plot`;
    log.replaceChildren(...chats[current].entries);
    log.scrollTop = log.scrollHeight;
  }

  // Text always goes in as text, never as HTML
  function addEntry(id, className, text) {
    const entry = document.createElement('div');
    entry.className = className;
    entry.textContent = text;
    chats[id].entries.push(entry);
    if (id === current) show();
    return entry;
  }

  function open(id) {
    if (working && id !== current) working.abort(); // the two of them shouldn't change the page at the same time
    current = id;
    show();
    if (isSignedIn()) input.focus();
  }

  // Returns the tool's answer as a message, and the picture if there is one
  async function callTool(id, call) {
    const { name, arguments: argumentsText } = call.function;
    let result;
    try {
      const tool = tools.find(tool => tool.name === name);
      if (!tool) throw new Error(`There is no tool "${name}".`);
      const args = JSON.parse(argumentsText || '{}');
      result = await tool.execute(args);
      addEntry(id, 'llm-action', DONE_TEXTS[name](args) + (result.error ? ', which gave an error' : ''));
    } catch (error) {
      result = { error: error.message };
      addEntry(id, 'llm-action', `Tried ${name}, but: ${error.message}`);
    }
    const { picture, ...rest } = result;
    return { picture, message: { role: 'tool', tool_call_id: call.id, content: JSON.stringify(picture ? { picture: 'in the next message' } : rest) } };
  }

  async function answer(id, text) {
    const { messages } = chats[id];
    const { signal } = working;
    if (messages.length === 0) messages.push({ role: 'system', content: INSTRUCTIONS + await getGuide() });
    const readPage = tools.find(tool => tool.name === 'read_page').execute;
    messages.push({ role: 'user', content: `${text}\n\n<page>${JSON.stringify(readPage())}</page>` });

    while (true) {
      const { model, message } = await complete({ model: ASSISTANTS[id].model, messages, tools, signal });
      find('.llm-model').textContent = model;
      const calls = message.tool_calls ?? [];
      // The messages have to stay complete: every tool call needs its answer, also when the user has clicked Stop
      const results = [];
      if (message.content) addEntry(id, 'llm-answer', message.content);
      for (const call of calls) {
        results.push(signal.aborted
          ? { message: { role: 'tool', tool_call_id: call.id, content: 'The user stopped this.' } }
          : await callTool(id, call));
      }
      messages.push(message, ...results.map(result => result.message));
      const pictures = results.map(result => result.picture).filter(Boolean);
      if (pictures.length > 0) {
        messages.push({ role: 'user', content: [
          { type: 'text', text: 'The picture from look_at_plot:' },
          ...pictures.map(url => ({ type: 'image_url', image_url: { url } }))
        ] });
      }
      signal.throwIfAborted();
      if (calls.length === 0) return;
    }
  }

  async function send() {
    const text = input.value.trim();
    if (!text || working) return;
    const id = current;
    input.value = '';
    working = new AbortController();
    const { signal } = working;
    addEntry(id, 'llm-question', text);
    find('.llm-working').hidden = false;
    try {
      await answer(id, text);
    } catch (error) {
      addEntry(id, 'llm-error', signal.aborted ? 'Stopped.' : error.message);
    } finally {
      working = null;
      find('.llm-working').hidden = true;
      show();
    }
  }

  document.getElementById('askClaudeBtn').addEventListener('click', () => open('claude'));
  document.getElementById('askChatGPTBtn').addEventListener('click', () => open('chatgpt'));
  find('.llm-close').addEventListener('click', () => { panel.hidden = true; });
  find('.llm-sign-in-button').addEventListener('click', () => signIn(getPageUrl(), current));
  find('.llm-sign-out').addEventListener('click', () => { signOut(); show(); });
  find('.llm-stop').addEventListener('click', () => working?.abort());
  find('form').addEventListener('submit', event => { event.preventDefault(); send(); });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send();
    }
  });

  const signInReturn = returnFromSignIn();
  if (signInReturn) {
    const id = signInReturn.note;
    signInReturn.finished.catch(error => addEntry(id, 'llm-error', error.message)).finally(() => open(id));
  }
}
