import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// An unescaped backtick inside a prompt template literal closes the string
// early; the rest is parsed as a property access plus a tagged template, which
// throws at runtime (e.g. "config.toolconfig.language.env is not a function"
// on every Script Generator refine request).
const FILES = ['geminiService.ts', 'server.ts'];

const isTemplate = (node: ts.Node) =>
  ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node);

const findBrokenTemplates = (file: string): string[] => {
  const source = fs.readFileSync(path.resolve(file), 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const problems: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isTaggedTemplateExpression(node)) {
      let tag: ts.Expression = node.tag;
      while (ts.isPropertyAccessExpression(tag)) tag = tag.expression;
      if (isTemplate(tag)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
        problems.push(`${file}:${line + 1}`);
      }
    }
    if (ts.isPropertyAccessExpression(node) && isTemplate(node.expression) && /^[a-z]+$/.test(node.name.text) && !['length', 'trim', 'split', 'replace', 'toLowerCase', 'toUpperCase'].includes(node.name.text)) {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
      problems.push(`${file}:${line + 1} (.${node.name.text})`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
};

test('prompt template literals are not split by unescaped backticks', () => {
  const problems = FILES.flatMap(findBrokenTemplates);
  assert.deepEqual(problems, []);
});

test('the refine prompt escapes the backticks around .env', () => {
  const source = fs.readFileSync(path.resolve('geminiService.ts'), 'utf8');
  const line = source.split(/\r?\n/).find(l => l.includes('If the user asks to update only one'));
  assert.ok(line, 'refine scope rule is present');
  assert.ok(line!.includes('\\`.env\\`'), 'backticks around .env must be escaped');
});
