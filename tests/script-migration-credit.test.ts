import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getCreditCost } from '../services/creditService';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

test('Script Migration costs 100 credits on every plan, in the browser and on the server', () => {
  assert.equal(getCreditCost('script_migration', 'analysis', 'Trial'), 100);
  assert.equal(getCreditCost('script_migration', 'analysis', 'Paid'), 100);
  assert.equal(getCreditCost('Script Migration', 'analysis', 'Paid'), 100);
  assert.match(read('server.ts'), /if \(f === 'script migration'\) return isExport \? 50 : 100;/);
});

test('the 100 credits are charged once, on click, before any AI work', () => {
  const modal = read('components/ScriptMigrationModal.tsx');
  const migrate = modal.slice(modal.indexOf('const handleMigrate = async'), modal.indexOf('const handleClose ='));
  const charge = migrate.indexOf('onChargeMigration()');
  assert.ok(charge > migrate.indexOf('onBeforeMigrate()'), 'credits are checked first');
  assert.ok(charge < migrate.indexOf('runScriptMigration('), 'charged before the AI starts');
  assert.equal(migrate.split('onChargeMigration()').length, 2, 'charged only once');

  const page = read('components/ScriptGenerator.tsx');
  const handlers = page.slice(page.indexOf('const handleMigrationCreditCheck'), page.indexOf('const resolveMigrationSourceFiles'));
  assert.equal(handlers.split("'script_migration'").length, 3, 'check and charge both use the Script Migration price');
  assert.doesNotMatch(handlers, /automation_script_generation/);
});
