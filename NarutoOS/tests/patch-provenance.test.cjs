const test = require('node:test');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('patch provenance separates source, inventory, compiler evidence and artifact integrity', () => {
  execFileSync('python3', ['-B', path.join(__dirname, 'fixtures/patch-provenance.py')], { stdio: 'inherit' });
});
