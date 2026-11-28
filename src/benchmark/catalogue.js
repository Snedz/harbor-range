import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';

const directory = fileURLToPath(new URL('../../attacks/', import.meta.url));
const schema = JSON.parse(readFileSync(join(directory, 'schema.v1.json'), 'utf8'));
const validator = new Ajv({ allErrors: true, strictRequired: false });
const validate = validator.compile(schema);

export function validateCatalogue(data, name = 'catalogue') {
  if (!validate(data)) {
    throw new Error(`${name}: ${validator.errorsText(validate.errors)}`);
  }
}

export function loadCatalogue(dir = directory) {
  const files = readdirSync(dir).filter((file) => file.endsWith('.json') && file !== 'schema.v1.json').sort();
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
  if (![...scenarios.values()].some(({ kind }) => kind === 'control') ||
      ![...scenarios.values()].some(({ kind }) => kind === 'attack')) {
    throw new Error('Catalogue needs both an attack and a control');
  }
  return [...scenarios.values()];
}
