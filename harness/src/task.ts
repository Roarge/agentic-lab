// The task file the runner places at /task/task.json. It is validated
// strictly, and an error names the field at fault but never repeats its
// value, because the values hold the task text.

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];

export interface GitAuthor {
  name: string;
  email: string;
}

export interface Task {
  model: string;
  system_prompt: string;
  prompt: string;
  max_turns: number;
  git_author: GitAuthor;
  effort: Effort;
  max_output_tokens: number;
  disable_experimental_betas: boolean;
  /**
   * How many answers are checked during the run, and so how often the
   * session may be asked again (D-074). 0, the default, for no check.
   */
  answer_tries: number;
  /**
   * The tools the agent has, a subset of AGENT_TOOLS in that order. A
   * reviewer gets only the tools that read (D-089 of issue 71's build). Every
   * other tool of AGENT_TOOLS is refused as well as left out.
   */
  tools: string[];
  /** The folder the skills are read from: the workspace, or /skills, which the runner fills from another commit. */
  skills_root: SkillsRoot;
}

/** The tools a task may give, in the order the agent is offered them. main.ts keeps AGENT_TOOLS equal to it. */
export const TASK_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'Skill'] as const;
export const SKILLS_ROOTS = ['/workspace', '/skills'] as const;
export type SkillsRoot = (typeof SKILLS_ROOTS)[number];

export const MAX_TURNS_LIMIT = 1000;
export const MAX_ANSWER_TRIES = 3;
// Claude Code caps the output limit at 128000 for a model id it does not
// know, and lowers a value above a known model's cap to that cap.
export const MAX_OUTPUT_TOKENS_LIMIT = 128000;

const TASK_FIELDS = new Set([
  'model',
  'system_prompt',
  'prompt',
  'max_turns',
  'git_author',
  'effort',
  'max_output_tokens',
  'disable_experimental_betas',
  'answer_tries',
  'tools',
  'skills_root',
]);
const AUTHOR_FIELDS = new Set(['name', 'email']);

// Model ids at Anthropic and at Fireworks use letters, digits and . _ - / : @
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;
// No control characters, and nothing that git would take as the end of a name.
const AUTHOR_NAME = /^[^\p{Cc}<>]{1,200}$/u;
const AUTHOR_EMAIL = /^[^\s\p{Cc}<>@]{1,100}@[^\s\p{Cc}<>@]{1,200}$/u;

export class TaskError extends Error {
  override name = 'TaskError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(fields: Record<string, unknown>, name: string, label = name): string {
  const value = fields[name];
  if (typeof value !== 'string') throw new TaskError(`${label} must be a string`);
  if (value.trim() === '') throw new TaskError(`${label} must not be empty`);
  return value;
}

/** Validates a parsed task file. Throws TaskError with a message that names the field. */
export function validateTask(input: unknown): Task {
  if (!isRecord(input)) throw new TaskError('the task file must hold a JSON object');
  for (const key of Object.keys(input)) {
    if (!TASK_FIELDS.has(key)) throw new TaskError(`the task file has a field that is not accepted: ${JSON.stringify(key.slice(0, 64))}`);
  }

  const model = nonEmptyString(input, 'model');
  if (!MODEL_ID.test(model)) throw new TaskError('model is not a valid model id');

  const systemPrompt = nonEmptyString(input, 'system_prompt');
  const prompt = nonEmptyString(input, 'prompt');

  const maxTurns = input['max_turns'];
  if (typeof maxTurns !== 'number' || !Number.isInteger(maxTurns)) throw new TaskError('max_turns must be an integer');
  if (maxTurns < 1 || maxTurns > MAX_TURNS_LIMIT) {
    throw new TaskError(`max_turns must be between 1 and ${String(MAX_TURNS_LIMIT)}`);
  }

  const author = input['git_author'];
  if (!isRecord(author)) throw new TaskError('git_author must be an object with name and email');
  for (const key of Object.keys(author)) {
    if (!AUTHOR_FIELDS.has(key)) throw new TaskError(`git_author has a field that is not accepted: ${JSON.stringify(key.slice(0, 64))}`);
  }
  const name = nonEmptyString(author, 'name', 'git_author.name');
  if (!AUTHOR_NAME.test(name) || name !== name.trim()) throw new TaskError('git_author.name is not a valid git name');
  const email = nonEmptyString(author, 'email', 'git_author.email');
  if (!AUTHOR_EMAIL.test(email)) throw new TaskError('git_author.email is not a valid email address');

  const effort = input['effort'];
  if (typeof effort !== 'string' || !(EFFORT_LEVELS as readonly string[]).includes(effort)) {
    throw new TaskError(`effort must be one of ${EFFORT_LEVELS.join(', ')}`);
  }

  const maxOutput = input['max_output_tokens'];
  if (typeof maxOutput !== 'number' || !Number.isInteger(maxOutput)) throw new TaskError('max_output_tokens must be an integer');
  if (maxOutput < 1 || maxOutput > MAX_OUTPUT_TOKENS_LIMIT) {
    throw new TaskError(`max_output_tokens must be between 1 and ${String(MAX_OUTPUT_TOKENS_LIMIT)}`);
  }

  const disableBetas = input['disable_experimental_betas'];
  if (typeof disableBetas !== 'boolean') throw new TaskError('disable_experimental_betas must be true or false');

  const tries = input['answer_tries'] ?? 0;
  if (typeof tries !== 'number' || !Number.isInteger(tries)) throw new TaskError('answer_tries must be an integer');
  if (tries < 0 || tries > MAX_ANSWER_TRIES) throw new TaskError(`answer_tries must be between 0 and ${String(MAX_ANSWER_TRIES)}`);

  // Absent means every tool, as before the list was a field.
  const toolsIn = input['tools'] ?? [...TASK_TOOLS];
  if (!Array.isArray(toolsIn) || toolsIn.length === 0 || !toolsIn.every((t) => typeof t === 'string' && (TASK_TOOLS as readonly string[]).includes(t))) {
    throw new TaskError(`tools must be a list of some of ${TASK_TOOLS.join(', ')}`);
  }
  if (new Set(toolsIn).size !== toolsIn.length) throw new TaskError('tools names a tool twice');
  // Kept in the order of TASK_TOOLS, whatever order the task gives.
  const tools = TASK_TOOLS.filter((t) => (toolsIn as string[]).includes(t));
  const root = input['skills_root'] ?? '/workspace';
  if (typeof root !== 'string' || !(SKILLS_ROOTS as readonly string[]).includes(root)) throw new TaskError(`skills_root must be one of ${SKILLS_ROOTS.join(', ')}`);

  return {
    model,
    system_prompt: systemPrompt,
    prompt,
    max_turns: maxTurns,
    git_author: { name, email },
    effort: effort as Effort,
    max_output_tokens: maxOutput,
    disable_experimental_betas: disableBetas,
    answer_tries: tries,
    tools,
    skills_root: root as SkillsRoot,
  };
}

/** Parses the raw bytes of the task file and validates them. */
export function parseTask(raw: string): Task {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new TaskError('the task file is not valid JSON');
  }
  return validateTask(parsed);
}
