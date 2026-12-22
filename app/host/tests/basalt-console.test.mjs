import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { consoleAddress } from '../src/lib/basalt-console.ts';

test('the Engine console frames only the local Basalt server root', () => {
  assert.equal(consoleAddress('http://127.0.0.1:8085/'), 'http://127.0.0.1:8085/');
  for (const bad of [null, 42, '', 'not a url', 'https://127.0.0.1:8085/', 'http://localhost:8085/', 'http://192.168.1.5:8085/', 'http://127.0.0.1/',
    'http://127.0.0.1:8085/v1', 'http://127.0.0.1:8085/?x=1', 'http://127.0.0.1:8085/#a', 'http://u:p@127.0.0.1:8085/', 'javascript:alert(1)', 'file:///C:/x'])
    assert.equal(consoleAddress(bad), null, String(bad));
});

test('the route, the side bar and the Model page lead to the Engine console', () => {
  const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../src/lib/router.ts'), /'console',/);
  assert.match(read('../src/app/App.tsx'), /case 'console':\s*return <BasaltConsoleScreen \/>/);
  assert.equal(read('../src/app/Sidebar.tsx').match(/route: 'console'|route="console"/g)?.length, 2);
  assert.match(read('../src/screens/Basalt.tsx'), /go\('console'\)/);
  assert.match(read('../src/screens/BasaltConsole.tsx'), /consoleAddress\(now\?\.console\)/);
});
