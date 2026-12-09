import assert from 'node:assert/strict';
import test from 'node:test';

// client.js is a browser artifact: it reads `window.__ModuleLoader__` at load
// time and returns a lazy factory. This test stands in for the browser loader
// so the registration contract (module id, slot key, entry shape) is verified
// without a real page.
const captured = [];
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      captured.push(spec);
    },
  },
};

await import('../client.js');

function fakeReact() {
  return {
    createElement: (...args) => ({ element: args }),
    Fragment: 'fragment',
  };
}

test('the client registers one module named after the package', () => {
  assert.equal(captured.length, 1);
  assert.equal(captured[0].id, '@yangyiqun747/dsh-plugin-playbook');
  assert.equal(typeof captured[0].factory, 'function');
});

test('the factory returns a slots-only plugin and mounts the settings page', () => {
  const module = captured[0].factory(name => {
    assert.equal(name, 'react', 'only react is required from the browser module table');
    return fakeReact();
  });

  assert.deepEqual(module.inject, ['slots']);
  assert.equal(typeof module.apply, 'function');

  const calls = [];
  module.apply({
    slots: {
      inject(key, callback) {
        calls.push(['inject', key]);
        const dispose = callback();
        calls.push(['register', dispose]);
      },
      register(spec, component) {
        calls.push(['register'], [spec, typeof component]);
        return () => {};
      },
    },
  });

  assert.deepEqual(calls[0], ['inject', 'settings.section']);
  const [section, sectionKind] = calls[2];
  assert.equal(section.name, 'settings.section');
  assert.equal(section.id, 'playbook');
  assert.equal(section.order, 30);
  assert.equal(typeof section.label, 'string');
  assert.ok(section.label.length > 0);
  assert.equal(sectionKind, 'function', 'the slot entry is a React component');

  assert.deepEqual(calls[4], ['inject', 'settings.section.icon']);
  const [icon, iconKind] = calls[6];
  assert.equal(icon.name, 'settings.section.icon');
  assert.equal(icon.id, 'playbook', 'the icon is addressed by the section id');
  assert.equal(iconKind, 'function');
});

test('both locales carry the verified-filter strings', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  for (const key of ['verifiedOnly', 'countVerified', 'staleBadge', 'staleHint']) {
    const hits = source.split(key + ':').length - 1;
    assert.ok(hits >= 2, `${key} must exist in both zh and en copy (found ${hits})`);
  }
  assert.match(source, /onlyVerified/, 'the workspace keeps a local verified-only toggle');
});
