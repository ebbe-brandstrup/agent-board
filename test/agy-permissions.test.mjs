import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { agyRecipeFindings } from '../scripts/docs-check.mjs';
import { agyHook } from '../src/agy/hooks.mjs';
import { ALLOWED_COMMANDS, EXAMPLE_RECIPE_INPUT, agyLaunchRecipe, agyPermissionRules, agySettings } from '../src/agy/permissions.mjs';
import { receiverCommand } from '../src/agy/receiver-command.mjs';
import { argumentsFor } from '../src/forms.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SUBCOMMANDS } from '../src/subcommands.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const AGY_HOOKS_JSON = JSON.parse(readFileSync(fileURLToPath(new URL('../plugins/agy/hooks.json', import.meta.url)), 'utf8'));

test('A19 agyPermissionRules emits exactly one rule per closed-list command (receiver verbatim, post, show and ask prefixes)', async () => {
  assert.deepEqual(ALLOWED_COMMANDS.map(({ name }) => name), ['receiver', 'post', 'show', 'ask']);

  const pluginRoot = '/path/to/agent-board/dist/agy-plugin';
  const member = 'run/critic';
  const rules = agyPermissionRules({ pluginRoot, member });

  assert.equal(rules.length, ALLOWED_COMMANDS.length);
  assert.deepEqual(rules, [
    `command(${receiverCommand({ pluginRoot, member })})`,
    `command(node '${pluginRoot}/board.mjs' post --from ${member})`,
    `command(node '${pluginRoot}/board.mjs' show --as ${member})`,
    `command(node '${pluginRoot}/board.mjs' ask --as ${member})`,
  ]);

  assert.deepEqual(agyPermissionRules({ pluginRoot: `${pluginRoot}/`, member }), rules, 'normalizes trailing slash');
  assert.deepEqual(agyPermissionRules({ pluginRoot, member: MemberId.parse(member) }), rules, 'accepts MemberId instance');
  assert.deepEqual(agySettings({ pluginRoot, member }), { permissions: { allow: rules } });

  const msgId = BoardId.fresh({ now: () => 0 }).toString();
  const parsed = argumentsFor(SUBCOMMANDS.show.form, ['--as', member, msgId]);
  assert.equal(parsed.as.toString(), member);
  assert.equal(parsed.msg.toString(), msgId);
  assert.equal(argumentsFor(SUBCOMMANDS.ask.form, ['--as', member, 'none']).as.toString(), member);

  const recipeOut = await SUBCOMMANDS['agy-recipe'].run({ as: MemberId.parse(member), plugin: pluginRoot });
  assert.deepEqual(recipeOut, {
    rules,
    settings: agySettings({ pluginRoot, member }),
    launch: agyLaunchRecipe({ pluginRoot, member }),
  });
});

test('A19a agyPermissionRules refuses pluginRoot characters that command(...) cannot carry safely and refuses invalid members without widening', () => {
  for (const badRoot of [
    '',
    '   ',
    '\t',
    undefined,
    null,
    42,
    '/path/with(paren/agy-plugin',
    '/path/with)paren/agy-plugin',
    "/path/with'quote/agy-plugin",
    '/path/with\nnewline/agy-plugin',
    '/path/with\rcarriage/agy-plugin',
    '/path/with\0null/agy-plugin',
    '--require=evil',
    '-e',
    'relative/agy-plugin',
  ]) {
    assert.throws(
      () => agyPermissionRules({ pluginRoot: badRoot, member: 'run/critic' }),
      refusedAs('bad-invocation'),
      `pluginRoot ${JSON.stringify(badRoot)}`,
    );
  }

  for (const badMember of ['', 'bad member', 'run/(critic)', "run/'critic'", undefined, null, 42]) {
    assert.throws(
      () => agyPermissionRules({ pluginRoot: '/path/to/agy-plugin', member: badMember }),
      refusedAs('bad-member'),
      `member ${JSON.stringify(badMember)}`,
    );
  }
});

test('A19b agyRecipeFindings passes when markdown includes the canonical launch recipe and reports a finding when omitted or altered', () => {
  const canonical = agyLaunchRecipe(EXAMPLE_RECIPE_INPUT);
  const validDoc = [
    '# Guide',
    '```sh',
    canonical,
    '```',
  ].join('\n');
  assert.deepEqual(agyRecipeFindings(validDoc, canonical), []);

  const missingDoc = '# Guide\n\nNo recipe here.\n';
  assert.equal(agyRecipeFindings(missingDoc, canonical).length, 1);

  const alteredDoc = [
    '# Guide',
    '```sh',
    canonical.replace('run/critic', 'run/other'),
    '```',
  ].join('\n');
  assert.equal(agyRecipeFindings(alteredDoc, canonical).length, 1);
});

test('A20 agyLaunchRecipe emits a session-only --settings launch command carrying agySettings alongside BOARD_MEMBER and -i', () => {
  const pluginRoot = '/path/to/agent-board/dist/agy-plugin';
  const member = 'run/critic';
  const settingsJson = JSON.stringify(agySettings({ pluginRoot, member }));
  const escapedSettings = `'${settingsJson.replaceAll("'", "'\\''")}'`;

  const recipe = agyLaunchRecipe({ pluginRoot, member });
  assert.equal(recipe, `BOARD_MEMBER=${member} agy --settings ${escapedSettings} -i 'Ready on the agent board.'`);

  const custom = agyLaunchRecipe({ pluginRoot, member, prompt: "Let's start." });
  assert.equal(custom, `BOARD_MEMBER=${member} agy --settings ${escapedSettings} -i 'Let'\\''s start.'`);

  for (const badPrompt of ['', '   ', null, 42, 'line1\nline2', 'line1\rline2', 'bad\0null']) {
    assert.throws(
      () => agyLaunchRecipe({ pluginRoot, member, prompt: badPrompt }),
      refusedAs('bad-invocation'),
      `prompt ${JSON.stringify(badPrompt)}`,
    );
  }
});

test('A21 agy plugin registers no PreToolUse hook and agyHook refuses pre-tool-use as a bad invocation', async () => {
  const pluginHooks = AGY_HOOKS_JSON['agent-board'];
  assert.ok(pluginHooks && typeof pluginHooks === 'object');
  assert.equal(Object.hasOwn(pluginHooks, 'PreToolUse'), false, 'hooks.json has no PreToolUse entry');

  await assert.rejects(
    () => agyHook('pre-tool-use', { env: {}, input: '{}', io: {} }),
    refusedAs('bad-invocation'),
  );
});
