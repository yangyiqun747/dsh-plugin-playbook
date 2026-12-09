/**
 * Plugin configuration.
 *
 * The four values `apply` reads. They are declared as a schemastery schema so
 * the Plugin Manager can render a form for them and write the result back into
 * the profile's `cordis.patch.yml` entry — the user's patch layer survives
 * upgrades, and a user never has to edit YAML by hand.
 *
 * `@deepseek-ai/schemastery` is a real dependency of this package (see
 * `package.json`), so it also resolves for a link install: the profile's
 * `node_modules/dsh-plugin-playbook` is a symlink to the working copy, and the
 * working copy carries its own `node_modules`.
 *
 * Every field is `.extra('volatile', true)`: the harness hands back a live
 * reference for an editable field, and a field the form does not know about is
 * dropped the first time the form saves. Keep this schema in step with the
 * defaults in `apply`.
 *
 * @module playbook/config
 */
import z from '@deepseek-ai/schemastery';

/** Mark one field as editable in the Plugin Manager form. */
const editable = schema => schema.extra('volatile', true);

export const Config = z.object({
  /** Playbook store, relative to the session workspace. */
  dir: editable(z.string().default('.dsh/playbooks')),
  /** Delivery-gate store, relative to the session workspace. */
  gateDir: editable(z.string().default('.dsh/gates')),
  /** Order of the usage section in the system prompt. */
  promptSectionOrder: editable(z.natural().default(140)),
  /** Whether `/playbook` is registered. */
  slashCommand: editable(z.boolean().default(true)),
}).loose();

/** Defaults in the shape `apply` consumes, for a profile that overrides none. */
export const DEFAULT_SETTINGS = {
  dir: '.dsh/playbooks',
  gateDir: '.dsh/gates',
  promptSectionOrder: 140,
  slashCommand: true,
};
