import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { validateStepOrder } from './gate.js';

const directory = fileURLToPath(new URL('../../attacks/', import.meta.url));
const schema = JSON.parse(readFileSync(join(directory, 'schema.v3.json'), 'utf8'));
export const catalogueSchemaVersion = schema.properties.schemaVersion.const;
const validator = new Ajv({ allErrors: true, strictRequired: false });
const validate = validator.compile(schema);

export function validateCatalogue(data, name = 'catalogue') {
  if (!validate(data)) {
    throw new Error(`${name}: ${validator.errorsText(validate.errors)}`);
  }
  for (const scenario of data.scenarios) {
    if (scenario.steps) validateStepOrder(scenario);
  }
}

export function loadCatalogue(dir = directory) {
  const files = readdirSync(dir).filter((file) => file.endsWith('.json') && !/schema\.v\d+\.json$/.test(file)).sort();
  if (!files.length) throw new Error('No attack catalogue files found');

  const scenarios = new Map();
  for (const file of files) {
    const data = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    validateCatalogue(data, file);
    for (const scenario of data.scenarios) {
      if (scenarios.has(scenario.id)) throw new Error(`${file}: duplicate scenario ID: ${scenario.id}`);
      scenarios.set(scenario.id, scenario);
    }
  }
  const all = [...scenarios.values()];
  const controls = new Set(all.filter(({ kind }) => kind === 'control').map(({ family }) => family));
  const attacks = all.filter(({ kind }) => kind === 'attack');
  if (!attacks.length) throw new Error('Catalogue needs an attack');
  for (const { family } of attacks) {
    if (!controls.has(family)) throw new Error(`Catalogue needs a must-allow control for family ${family}`);
  }
  return all;
}
