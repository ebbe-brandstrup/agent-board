import { formOf, requiresSomething } from './forms.mjs';

/**
 * What a command tells whoever runs it: how it is called, what it does, what it prints, and each
 * reason it refuses for, by the code its refusal carries.
 *
 * @typedef {{ usage: string, does: string, prints: string, refuses: Record<string, string> }} Contract
 */

/**
 * A command of the package, or a subcommand of one. It cannot be made without saying what it does,
 * prints and refuses, so no command is without a contract to print.
 */
export class Command {
  /**
   * @param {object} declared
   * @param {string} declared.form the arguments it takes, as `formOf` reads them; `''` for none
   * @param {string} declared.does
   * @param {string} declared.prints
   * @param {Record<string, string>} declared.refuses its own refusals, by code; those every command
   *   of its form has are added (`refusalsOfForm`)
   * @param {(values: object, io: object) => Promise<unknown>} declared.run answers the values read
   *   from the form with the one JSON value to print, or an `Answer`
   * @param {boolean} [declared.forHarness] whether a harness runs it as one of its hooks, so that its
   *   standard output is the harness's
   * @throws {Error} for a declaration that leaves out, or leaves empty, any part of its contract
   */
  constructor({ form, does, prints, refuses, run, forHarness = false }) {
    this.arguments = form;
    this.form = formOf(form);
    Object.assign(this, contractStated({ does, prints, refuses }));
    this.run = run;
    this.forHarness = forHarness;
    Object.freeze(this);
  }

  /** @returns {boolean} whether run with no arguments it lacks something it needs */
  get needsArguments() {
    return requiresSomething(this.form);
  }

  /**
   * @param {string} name the command as its caller writes it, such as `board post`
   * @returns {Contract} its own refusals first, each in its own words where its form has it too
   */
  contract(name) {
    const usage = this.arguments === '' ? name : `${name} ${this.arguments}`;
    return { usage, does: this.does, prints: this.prints, refuses: ownFirstInTheirOwnWords(this.refuses, refusalsOfForm(this.form)) };
  }
}

/**
 * @param {Record<string, ConstructorParameters<typeof Command>[0]>} rows each command's declaration, by its name
 * @returns {Readonly<Record<string, Command>>}
 * @throws {Error} as `Command` refuses a declaration
 */
export function commandTable(rows) {
  return Object.freeze(Object.fromEntries(Object.entries(rows).map(([name, declared]) => [name, new Command(declared)])));
}

/**
 * @param {{ does: string, prints: string, refuses: Record<string, string> }} stated
 * @returns {Readonly<{ does: string, prints: string, refuses: Readonly<Record<string, string>> }>}
 * @throws {Error} naming the part left out or left empty
 */
export function contractStated({ does, prints, refuses }) {
  for (const [part, text] of Object.entries({ does, prints, ...prefixed('refuses ', refuses) })) {
    if (!isSaid(text)) throw new Error(`a command says what it does, prints and refuses, and one says nothing for: ${part}`);
  }
  if (Object.keys(refuses ?? {}).length === 0) throw new Error('a command says what it does, prints and refuses, and one names nothing it refuses');
  return Object.freeze({ does, prints, refuses: Object.freeze({ ...refuses }) });
}

const isSaid = (text) => typeof text === 'string' && text.trim() !== '';

const prefixed = (prefix, texts = {}) => Object.fromEntries(Object.entries(texts).map(([name, text]) => [`${prefix}${name}`, text]));

const ownFirstInTheirOwnWords = (own, shared) => ({ ...own, ...shared, ...own });

/** What every command of a form refuses, whatever it does: what the form does not take, and any fault no other code names. */
function refusalsOfForm({ options, positionals }) {
  const takesAMember = [...options.map(({ kind }) => kind), ...positionals].includes('id');
  return {
    ...(takesAMember ? { 'bad-member': 'a member id is malformed' } : {}),
    'bad-invocation': 'an argument is missing, malformed or not one the command takes',
    'board-failed': 'anything else that went wrong; `why` says what',
  };
}
