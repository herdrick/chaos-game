// The Claude, ChatGPT and local model buttons, and the chat panel that they open. The LLM works the page through the tools in page-tools.js.
import { getGuide } from './page-tools.js?v=0137ed0';
import * as openRouter from './openrouter.js?v=bba6f69';
import * as localModel from './local-model.js?v=124b175';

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
  },
  local: { name: 'Local model' }
};
const isLocal = id => id === 'local';
const isReady = id => isLocal(id) ? localModel.isConnected() : openRouter.isSignedIn();

const INSTRUCTIONS = `You are in a chat panel on the Interactive Chaos Game page, and your tools work that page. Do what the user asks by using the tools, rather than by telling them what to do.

- Change the code with change_code. Don't paste code into the chat, and don't make links: where the guide below tells you to give the user code or a link, use the tools instead.
- If you aren't sure how something in MathJS behaves, try it with change_code and read the result, rather than thinking about it for long.
- If there is an error, fix it and try again. After a change to the code, use look_at_plot to check that the plot is what the user wanted.
- Each message from the user comes with the state of the page at that moment. The user may have changed it since your last message.
- Use only ASCII characters in the code, because the page's Share button needs that.
- Keep what the user didn't ask you to change.
- Answer in a sentence or two of plain text, without Markdown.

Here is the guide to writing code for the page.

`;

const PROGRESS_LENGTH = 300;

const DONE_TEXTS = {
  read_page: () => 'Read the page',
  change_code: ({ initializationCode, nextPointCode }) =>
    `Changed the ${[initializationCode !== undefined && 'initialization', nextPointCode !== undefined && 'next point'].filter(Boolean).join(' and ')} code`,
  move_sliders: ({ moves }) => moves.map(({ label, value }) => `Moved "${label}" to ${value}`).join(', '),
  click_button: ({ button }) => `Clicked "${button}"`,
  turn_camera: () => 'Turned the camera',
  look_at_plot: () => 'Looked at the plot'
};

function getCutOffText(id, tokens) {
  const start = `It ran out of room before it finished${tokens ? `, at ${tokens} tokens` : ''}.`;
  return isLocal(id) ? `${start} Give the model a longer context, or use one that thinks less.` : `${start} Try asking for less at once.`;
}

const hasPicture = ({ content }) => Array.isArray(content) && content.some(({ type }) => type === 'image_url');
const removePictures = message => hasPicture(message) ? { ...message, content: "You can't see pictures, so work without look_at_plot." } : message;

// Call this before anything reads the URL. getPageUrl returns a URL that brings back the page as it is now.
export function initLLMChat(tools, getPageUrl) {
  const panel = document.getElementById('llm-chat');
  const find = selector => panel.querySelector(selector);
  const log = find('.llm-log');
  const input = find('textarea');
  const workingText = find('.llm-working');
  const addressInput = find('.llm-address');
  const chats = Object.fromEntries(Object.keys(ASSISTANTS).map(id => [id, { messages: [], entries: [] }]));
  let current = null; // a key of ASSISTANTS
  let working = null; // the AbortController of the answer that is being made

  function show() {
    const { name, ownPlan } = ASSISTANTS[current];
    const ready = isReady(current);
    panel.hidden = false;
    find('.llm-title').textContent = name;
    find('.llm-model').textContent = chats[current].model ?? '';
    find('.llm-model').hidden = isLocal(current);
    find('.llm-local-models').hidden = !isLocal(current) || !ready;
    find('.llm-sign-in').hidden = isLocal(current) || ready;
    find('.llm-own-plan').textContent = ownPlan;
    find('.llm-connect').hidden = !isLocal(current) || ready;
    find('.llm-sign-out').hidden = !ready;
    find('.llm-sign-out').textContent = isLocal(current) ? 'Disconnect' : 'Sign out';
    find('.llm-send-form').hidden = !ready;
    find('.llm-send').hidden = working !== null;
    find('.llm-stop').hidden = working === null;
    input.placeholder = `Ask ${isLocal(current) ? 'it' : name} to change the plot`;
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
    if (isReady(id)) {
      input.focus();
    } else if (isLocal(id)) {
      const { address } = localModel.readSettings();
      addressInput.value = address ?? localModel.DEFAULT_ADDRESS;
      if (address) connect(); // it worked before
    }
  }

  async function connect() {
    const connectButton = find('.llm-connect-button');
    const errorText = find('.llm-connect-error');
    errorText.textContent = '';
    connectButton.disabled = true;
    try {
      await localModel.connect(addressInput.value);
      const selected = localModel.getSelectedModel().id;
      find('.llm-local-models').replaceChildren(...localModel.getModels().map(({ id }) => new Option(id, id, false, id === selected)));
    } catch (error) {
      errorText.textContent = error.message;
    } finally {
      connectButton.disabled = false;
    }
    if (isLocal(current)) show();
    if (localModel.isConnected()) input.focus();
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

  // Shows the end of what the local model is writing, because it can take minutes
  function onProgress(text) {
    workingText.textContent = `Working... ${text.slice(-PROGRESS_LENGTH)}`;
  }

  // Returns what requestCompletion() returns
  async function complete(id, signal) {
    const { messages } = chats[id];
    if (!isLocal(id)) return openRouter.complete({ model: ASSISTANTS[id].model, messages, tools, signal });

    // Not every local model can see pictures, and we don't always know that before trying
    const model = localModel.getSelectedModel();
    const completeBlind = () => localModel.complete({ messages: messages.map(removePictures), tools: tools.filter(tool => tool.name !== 'look_at_plot'), signal, onProgress });
    if (model.canSee === false) return completeBlind();
    try {
      return await localModel.complete({ messages, tools, signal, onProgress });
    } catch (error) {
      if (!error.status || !messages.some(hasPicture)) throw error;
      const answer = await completeBlind();
      model.canSee = false; // it was the pictures
      return answer;
    }
  }

  async function answer(id, text) {
    const { messages } = chats[id];
    const { signal } = working;
    if (messages.length === 0) messages.push({ role: 'system', content: INSTRUCTIONS + await getGuide() });
    const readPage = tools.find(tool => tool.name === 'read_page').execute;
    messages.push({ role: 'user', content: `${text}\n\n<page>${JSON.stringify(readPage())}</page>` });

    while (true) {
      workingText.textContent = 'Working...';
      const { model, message, isCutOff, tokens } = await complete(id, signal);
      chats[id].model = model;
      if (id === current) show();
      if (isCutOff) throw new Error(getCutOffText(id, tokens)); // the answer isn't complete, so it can't be used
      const calls = message.tool_calls ?? [];
      // The messages have to stay complete: every tool call needs its answer, also when the user has clicked Stop
      const results = [];
      if (message.content) addEntry(id, 'llm-answer', message.content);
      for (const call of calls) {
        results.push(signal.aborted
          ? { message: { role: 'tool', tool_call_id: call.id, content: 'The user stopped this.' } }
          : await callTool(id, call));
      }
      // Some local servers don't accept null
      messages.push(isLocal(id) ? { ...message, content: message.content ?? '' } : message, ...results.map(result => result.message));
      const pictures = results.map(result => result.picture).filter(Boolean);
      if (pictures.length > 0) {
        messages.push({ role: 'user', content: [
          { type: 'text', text: 'The picture from look_at_plot:' },
          ...pictures.map(url => ({ type: 'image_url', image_url: { url } }))
        ] });
      }
      signal.throwIfAborted();
      if (calls.length === 0) {
        if (!message.content) throw new Error('It stopped without an answer.');
        return;
      }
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
    workingText.textContent = 'Working...';
    workingText.hidden = false;
    try {
      await answer(id, text);
    } catch (error) {
      addEntry(id, 'llm-error', signal.aborted ? 'Stopped.' : error.message);
    } finally {
      working = null;
      workingText.hidden = true;
      show();
    }
  }

  document.getElementById('askClaudeBtn').addEventListener('click', () => open('claude'));
  document.getElementById('askChatGPTBtn').addEventListener('click', () => open('chatgpt'));
  find('.llm-close').addEventListener('click', () => { panel.hidden = true; });
  document.getElementById('askLocalModelBtn').addEventListener('click', () => open('local'));
  find('.llm-sign-in-button').addEventListener('click', () => openRouter.signIn(getPageUrl(), current));
  find('.llm-sign-out').addEventListener('click', () => {
    working?.abort();
    if (isLocal(current)) localModel.disconnect();
    else openRouter.signOut();
    show();
  });
  find('.llm-connect').addEventListener('submit', event => { event.preventDefault(); connect(); });
  find('.llm-local-models').addEventListener('change', event => localModel.selectModel(event.target.value));
  find('.llm-stop').addEventListener('click', () => working?.abort());
  find('.llm-send-form').addEventListener('submit', event => { event.preventDefault(); send(); });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send();
    }
  });

  const signInReturn = openRouter.returnFromSignIn();
  if (signInReturn) {
    const id = signInReturn.note;
    signInReturn.finished.catch(error => addEntry(id, 'llm-error', error.message)).finally(() => open(id));
  }
}
