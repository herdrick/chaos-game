// The tools that let an LLM work the 3D page: read it, change the code, move the sliders, click the buttons, look at the plot.
// They're used by the chat on the page (llm-chat.js), and by browsers that have an LLM of their own (WebMCP).

// The website doesn't include the skills, so they come from GitHub. A preview of a pull request on raw.githack.com uses its own.
const SKILLS_URL = location.hostname === 'raw.githack.com'
  ? new URL('../skills/', location.href).href
  : 'https://raw.githubusercontent.com/herdrick/chaos-game/main/skills/';
// What an LLM with the page's tools doesn't need to know. Leaving it out saves time and room, above all for local models.
const UNNEEDED_SECTIONS = ["If you can't: what to give the user", 'Making a link', 'Checking code'];
const PLOT_TIMEOUT_MS = 30000; // the LLM gets an answer after this long, even if points are still being plotted
const IDLE_MS = 400; // longer than the delay between a slider's move and the new plot
const MAX_WRITTEN_LENGTH = 3000;

const BUTTON_IDS = {
  'New point cloud': 'generateBtn',
  'Add points': 'generateAddBtn',
  'Stop': 'stopBtn',
  'Reset sliders': 'resetSlidersBtn',
  'Reset camera': 'resetCameraBtn',
  'Perspective camera': 'perspectiveCameraBtn',
  'Orthographic camera': 'orthographicCameraBtn',
  'Show scaffolding': 'scaffolding-toggle'
};

const element = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function removeSections(skill) {
  return skill.split(/^(?=## )/m).filter(section => !UNNEEDED_SECTIONS.some(title => section.startsWith(`## ${title}\n`))).join('');
}

let guide = null;
// The two skills: how to write MathJS, and what this page adds to it
export function getGuide() {
  guide ??= Promise.all(['mathjs', 'chaos-game-scripting'].map(async name => {
    const response = await fetch(`${SKILLS_URL}${name}/SKILL.md`);
    if (!response.ok) throw new Error(`Couldn't load the ${name} skill (${response.status}).`);
    return removeSections(await response.text());
  })).then(skills => skills.join('\n\n')).catch(error => {
    guide = null; // so that the next call tries again
    throw error;
  });
  return guide;
}

// page: what chaos-game-3d.js provides
//   isPlotting(), sliderInstances, getWrittenText(), turnCamera(degreesAround, degreesUp, distance), getPicture()
export function createPageTools(page) {
  async function waitForPlot() {
    const start = performance.now();
    let idleSince = start;
    while (performance.now() - idleSince < IDLE_MS && performance.now() - start < PLOT_TIMEOUT_MS) {
      await wait(50);
      if (page.isPlotting()) idleSince = performance.now();
    }
  }

  // error and written are what the page shows after running the code
  function readResult() {
    const written = page.getWrittenText();
    return {
      status: page.isPlotting() ? element('progress-indicator').textContent : 'finished',
      error: element('errorMessage').innerText.trim() || null,
      written: written.length > MAX_WRITTEN_LENGTH ? written.slice(0, MAX_WRITTEN_LENGTH) + '... (there is more)' : written || null,
      sliders: [...page.sliderInstances].map(([label, slider]) => {
        const { range, step } = slider.options;
        return { label, value: Number(slider.get()), min: range.min, max: range.max, step };
      })
    };
  }

  function readPage() {
    return {
      initializationCode: element('initializationMathJSCode').value,
      nextPointCode: element('nextVertexAndPointMathJSCode').value,
      ...readResult()
    };
  }

  const tools = [
    {
      name: 'read_page',
      description: 'Read both code panes, the sliders, and any error or written text on the page.',
      parameters: {},
      readOnly: true,
      execute: readPage
    },
    {
      name: 'change_code',
      description: 'Replace the code in one or both panes, plot it, and get the result, including any error. Give the complete code of a pane. A pane that you leave out stays as it is. Changing code puts the sliders back at their starting values.',
      parameters: {
        initializationCode: { type: 'string', description: 'MathJS code that runs once, before the first point' },
        nextPointCode: { type: 'string', description: 'MathJS code that runs for every point, and sets nextPoint' }
      },
      async execute({ initializationCode, nextPointCode }) {
        if (initializationCode !== undefined) element('initializationMathJSCode').value = initializationCode;
        if (nextPointCode !== undefined) element('nextVertexAndPointMathJSCode').value = nextPointCode;
        element('customizeMathJSCode').open = true; // so that the user sees the change
        element('generateBtn').click();
        await waitForPlot();
        return readResult();
      }
    },
    {
      name: 'move_sliders',
      description: 'Move one or more sliders to new values. This plots again.',
      parameters: {
        moves: {
          type: 'array',
          items: {
            type: 'object',
            properties: { label: { type: 'string' }, value: { type: 'number' } },
            required: ['label', 'value'],
            additionalProperties: false
          }
        }
      },
      required: ['moves'],
      async execute({ moves }) {
        for (const { label } of moves) {
          if (!page.sliderInstances.has(label)) {
            throw new Error(`There is no slider "${label}". The sliders are: ${[...page.sliderInstances.keys()].join(', ') || 'none'}.`);
          }
        }
        for (const { label, value } of moves) page.sliderInstances.get(label).set(value);
        await waitForPlot();
        return readResult();
      }
    },
    {
      name: 'click_button',
      description: 'Click a button on the page. "New point cloud" plots again, and "Add points" plots more points on top of those that are there. "Show scaffolding" switches the axes and targets on or off.',
      parameters: { button: { type: 'string', enum: Object.keys(BUTTON_IDS) } },
      required: ['button'],
      async execute({ button }) {
        if (!Object.hasOwn(BUTTON_IDS, button)) throw new Error(`There is no button "${button}".`);
        element(BUTTON_IDS[button]).click();
        await waitForPlot();
        return readResult();
      }
    },
    {
      name: 'turn_camera',
      description: 'Look at the plot from another side. The camera always looks at the center, [0, 0, 0]. The view that the page starts with is 102 degrees around and 10 up for a 3D plot, and 0 around and 90 up for a 2D plot.',
      parameters: {
        degreesAround: { type: 'number', description: 'Around the z axis. At 0, x points right. At 90, y points right.' },
        degreesUp: { type: 'number', description: 'Above the xy plane: 90 looks straight down, 0 looks from the side, and -90 looks straight up.' },
        distance: { type: 'number', description: 'From the center. 860 shows about -600 to 600 on each axis, and smaller is closer.' }
      },
      required: ['degreesAround', 'degreesUp'],
      execute({ degreesAround, degreesUp, distance = 860 }) {
        page.turnCamera(degreesAround, degreesUp, distance);
        return { done: true };
      }
    },
    {
      name: 'look_at_plot',
      description: 'Get a picture of the plot as the user sees it now.',
      parameters: {},
      readOnly: true,
      execute: () => ({ picture: page.getPicture() })
    }
  ];

  return tools.map(({ parameters, required = [], ...tool }) => ({
    ...tool,
    inputSchema: { type: 'object', properties: parameters, required, additionalProperties: false }
  }));
}

// WebMCP: lets an LLM that is built into the browser use the tools. In December 2026 that is the ChatGPT desktop app, among others.
// The API has moved from navigator to document, and is about to move to window.toolManager.
export async function offerToolsToBrowser(tools) {
  const registry = [window.toolManager, document.modelContext, navigator.modelContext].find(object => object?.registerTool);
  if (!registry) return;

  const guideTool = {
    name: 'read_guide',
    description: 'Read how to write code for this page. Read this before change_code: the code is MathJS, which is not JavaScript.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    readOnly: true,
    execute: async () => ({ guide: await getGuide() })
  };
  // These LLMs can see the page themselves
  const offered = [guideTool, ...tools.filter(tool => tool.name !== 'look_at_plot')];
  for (const { name, description, inputSchema, readOnly = false, execute } of offered) {
    await registry.registerTool({
      name,
      description,
      inputSchema,
      annotations: { readOnlyHint: readOnly },
      execute: async input => {
        try {
          return await execute(input ?? {});
        } catch (error) {
          return { error: error.message };
        }
      }
    });
  }
}
