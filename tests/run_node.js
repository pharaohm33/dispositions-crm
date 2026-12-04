// Runs the backend tests with Node (GitHub Actions):  node tests/run_node.js
// Exits with 1 when any test fails. On a Mac without Node use: osascript -l JavaScript tests/publish_driver.jxa
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const core = require('vm').runInThisContext(fs.readFileSync(path.join(__dirname, 'driver_core.js'), 'utf8'));
const result = core({ read: function (p) { return fs.readFileSync(p, 'utf8'); }, root: root });
console.log(result.report);
process.exit(result.failed ? 1 : 0);
